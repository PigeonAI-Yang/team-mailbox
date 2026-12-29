"""团队邮箱管家桌面端入口（pywebview 原生窗口 + Bun 后端子进程）。

启动流程：
  1. 命名 Mutex 单实例：已有桌面窗口则还原并置前，本进程退出 0。
  2. 探测 127.0.0.1:8788：未监听则由本进程拉起 Bun 后端；已是自家服务则直接复用；
     被其它程序占用则原生弹窗提示并退出 2。
  3. 主线程用 pywebview/Edge WebView2 打开原生窗口；pywebview 不可用时回退系统浏览器。
  4. 若 Bun 是本进程启动的，用 Windows Job Object 绑定进程树，窗口关闭后彻底清理并等待端口释放。

由 pythonw.exe 启动时无控制台窗口；日志写 logs/desktop.log，Bun 输出写 logs/backend.log。
"""
from __future__ import annotations

import http.client
import logging
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path
from typing import Any, Optional

BASE_DIR = Path(__file__).resolve().parent

WINDOW_TITLE = "团队邮箱管家"
WINDOW_WIDTH = 1280
WINDOW_HEIGHT = 860
WINDOW_MIN_SIZE = (960, 640)
HOST = "127.0.0.1"
PORT = 8788
ICON_FILE = BASE_DIR / "app.ico"

LOG_FILE = BASE_DIR / "logs" / "desktop.log"
BACKEND_LOG_FILE = BASE_DIR / "logs" / "backend.log"

PROBE_TIMEOUT = 0.6
HTTP_TIMEOUT = 1.5
BACKEND_START_TIMEOUT = 25.0
BACKEND_STOP_TIMEOUT = 3.0
PORT_RELEASE_TIMEOUT = 8.0

PROBE_DOWN = "down"
PROBE_OURS = "ours"
PROBE_FOREIGN = "foreign"

MUTEX_NAME = r"Local\TeamMailbox.DesktopApp"
ERROR_ALREADY_EXISTS = 183
SW_RESTORE = 9
CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0

JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
JobObjectExtendedLimitInformation = 9

log = logging.getLogger("team_mailbox.desktop")

# 模块级持有 Mutex / Job Object 句柄，直到进程结束（防止被 GC 或提前 CloseHandle）。
_mutex_handle: Any = None
_job_handle: Any = None


# =====================================================================
# 日志与 pythonw 流保护
# =====================================================================
def _ensure_pythonw_streams() -> None:
    """pythonw.exe 下 sys.stdout/sys.stderr 可能是 None；补成 devnull，避免 print/traceback 崩溃。"""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


def _setup_logging() -> None:
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        handler: logging.Handler = logging.FileHandler(LOG_FILE, encoding="utf-8")
    except OSError:
        handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s [%(threadName)s] %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    for old in list(root.handlers):
        root.removeHandler(old)
    root.addHandler(handler)
    log.setLevel(logging.INFO)


def write_fatal_log(message: str) -> None:
    """logging 尚未初始化时的最后兜底；绝不向 stderr/stdout 依赖输出。"""
    try:
        LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} FATAL {message}\n")
    except OSError:
        pass


# =====================================================================
# 单实例（命名 Mutex + 唤起已有窗口）
# =====================================================================
def acquire_single_instance() -> tuple[bool, bool]:
    """抢命名 Mutex。返回 (is_first, already_exists)；非 Windows 恒为 (True, False)。"""
    global _mutex_handle
    if os.name != "nt":
        return True, False
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    already = ctypes.get_last_error() == ERROR_ALREADY_EXISTS
    if not handle:
        return True, False
    _mutex_handle = handle
    return (not already), already


def focus_existing_window(title: str = WINDOW_TITLE) -> bool:
    """找到标题精确等于 title 的已有窗口 → 还原 + 置前。找不到返回 False。"""
    if os.name != "nt":
        return False
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    user32.FindWindowW.restype = wintypes.HWND
    user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
    user32.ShowWindow.restype = wintypes.BOOL
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.SetForegroundWindow.restype = wintypes.BOOL
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]

    hwnd = user32.FindWindowW(None, title)
    if not hwnd:
        return False
    user32.ShowWindow(hwnd, SW_RESTORE)
    user32.SetForegroundWindow(hwnd)
    return True


def show_error_messagebox(message: str) -> None:
    """原生 MessageBoxW 提示；失败时仅写日志。"""
    if os.name != "nt":
        return
    try:
        import ctypes

        user32 = ctypes.WinDLL("user32", use_last_error=True)
        user32.MessageBoxW(None, message, WINDOW_TITLE, 0x10)
    except Exception:
        log.exception("MessageBoxW 显示失败")


# =====================================================================
# 后端探测（http.client 直连，不走系统代理）
# =====================================================================
def tcp_open(host: str, port: int, timeout: float = PROBE_TIMEOUT) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def fetch_get(
    host: str,
    port: int,
    path: str,
    timeout: float = HTTP_TIMEOUT,
    max_bytes: int = 65536,
) -> Optional[tuple[int, dict[str, str], bytes]]:
    """GET 指定路径，返回 (status, headers, body前缀)。失败返回 None；响应体不写入日志。"""
    conn: Optional[http.client.HTTPConnection] = None
    try:
        conn = http.client.HTTPConnection(host, port, timeout=timeout)
        conn.request("GET", path, headers={"Accept": "text/html,application/json"})
        resp = conn.getresponse()
        body = resp.read(max_bytes)
        headers = {str(k).lower(): str(v) for k, v in resp.getheaders()}
        return resp.status, headers, body
    except (OSError, http.client.HTTPException, ValueError):
        return None
    finally:
        if conn is not None:
            conn.close()


def is_own_root(result: Optional[tuple[int, dict[str, str], bytes]]) -> bool:
    """自家页面判定：GET / 200 且 HTML 中含团队邮箱管家标题。"""
    if result is None:
        return False
    status, headers, body = result
    if status != 200 or "text/html" not in headers.get("content-type", ""):
        return False
    return "团队邮箱管家" in body.decode("utf-8", errors="ignore")


def is_own_accounts_api(result: Optional[tuple[int, dict[str, str], bytes]]) -> bool:
    """自家 API 判定：/api/accounts 是 200 JSON、带 accounts 键并带本项目 CSP 头。"""
    if result is None:
        return False
    status, headers, body = result
    if status != 200 or "application/json" not in headers.get("content-type", ""):
        return False
    csp = headers.get("content-security-policy", "")
    return body.lstrip().startswith(b'{"accounts"') and "default-src 'self'" in csp


def probe_backend(host: str = HOST, port: int = PORT) -> str:
    """返回 PROBE_DOWN / PROBE_OURS / PROBE_FOREIGN。"""
    if not tcp_open(host, port):
        return PROBE_DOWN
    if is_own_root(fetch_get(host, port, "/")):
        return PROBE_OURS
    if is_own_accounts_api(fetch_get(host, port, "/api/accounts", max_bytes=4096)):
        return PROBE_OURS
    return PROBE_FOREIGN


def wait_backend_ready(proc: subprocess.Popen[Any], host: str = HOST, port: int = PORT, timeout: float = BACKEND_START_TIMEOUT) -> bool:
    """轮询直到自家页面 200；Bun 子进程提前退出或超时返回 False。"""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if probe_backend(host, port) == PROBE_OURS:
            return True
        exit_code = proc.poll()
        if exit_code is not None:
            log.error("Bun 后端提前退出 exit_code=%s，详见 %s", exit_code, BACKEND_LOG_FILE)
            return False
        time.sleep(0.2)
    return False


def wait_port_free(host: str, port: int, timeout: float = PORT_RELEASE_TIMEOUT) -> bool:
    """每 0.1s 探测端口；超时仍开放返回 False。"""
    deadline = time.monotonic() + timeout
    while True:
        if not tcp_open(host, port, timeout=0.2):
            return True
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        time.sleep(min(0.1, remaining))


# =====================================================================
# Bun 后端子进程与 Windows Job Object
# =====================================================================
def find_bun_executable() -> Optional[str]:
    """先查 PATH，再查 winget 的 Bun 固定安装位置。"""
    found = shutil.which("bun")
    if found:
        return found

    local_app_data = os.environ.get("LOCALAPPDATA")
    roots = []
    if local_app_data:
        roots.append(Path(local_app_data) / "Microsoft" / "WinGet" / "Packages")
    roots.append(Path.home() / "AppData" / "Local" / "Microsoft" / "WinGet" / "Packages")

    for root in roots:
        direct = root / "Oven-sh.Bun_Microsoft.Winget.Source_8wekyb3d8bbwe" / "bun-windows-x64" / "bun.exe"
        if direct.is_file():
            return str(direct)
        try:
            for package_dir in root.glob("Oven-sh.Bun*"):
                candidate = package_dir / "bun-windows-x64" / "bun.exe"
                if candidate.is_file():
                    return str(candidate)
        except OSError:
            continue
    return None


def _job_structures() -> tuple[Any, Any]:
    import ctypes

    class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", ctypes.c_uint32),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", ctypes.c_uint32),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", ctypes.c_uint32),
            ("SchedulingClass", ctypes.c_uint32),
        ]

    class IO_COUNTERS(ctypes.Structure):
        _fields_ = [
            ("ReadOperationCount", ctypes.c_uint64),
            ("WriteOperationCount", ctypes.c_uint64),
            ("OtherOperationCount", ctypes.c_uint64),
            ("ReadTransferCount", ctypes.c_uint64),
            ("WriteTransferCount", ctypes.c_uint64),
            ("OtherTransferCount", ctypes.c_uint64),
        ]

    class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
            ("IoInfo", IO_COUNTERS),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    return JOBOBJECT_EXTENDED_LIMIT_INFORMATION, IO_COUNTERS


def assign_process_to_job(proc: subprocess.Popen[Any]) -> bool:
    """把子进程绑定到 KILL_ON_JOB_CLOSE Job Object；成功则模块级持有 job 句柄。"""
    global _job_handle
    if os.name != "nt":
        return False
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel32.SetInformationJobObject.restype = wintypes.BOOL
    kernel32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        log.warning("CreateJobObjectW 失败 error=%s", ctypes.get_last_error())
        return False

    extended_type, _ = _job_structures()
    info = extended_type()
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not kernel32.SetInformationJobObject(job, JobObjectExtendedLimitInformation, ctypes.byref(info), ctypes.sizeof(info)):
        error = ctypes.get_last_error()
        kernel32.CloseHandle(job)
        log.warning("SetInformationJobObject 失败 error=%s", error)
        return False

    process_handle = int(getattr(proc, "_handle", 0) or 0)
    opened_handle: Optional[int] = None
    if not process_handle:
        kernel32.OpenProcess.restype = wintypes.HANDLE
        kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        opened_handle = kernel32.OpenProcess(0x1F0FFF, False, proc.pid)
        process_handle = int(opened_handle or 0)

    ok = bool(process_handle) and bool(kernel32.AssignProcessToJobObject(job, process_handle))
    if opened_handle:
        kernel32.CloseHandle(opened_handle)
    if not ok:
        error = ctypes.get_last_error()
        kernel32.CloseHandle(job)
        log.warning("AssignProcessToJobObject 失败 pid=%s error=%s", proc.pid, error)
        return False

    _job_handle = job
    log.info("Bun 子进程已绑定 Job Object pid=%s", proc.pid)
    return True


def start_backend_process() -> subprocess.Popen[Any]:
    """启动 Bun 后端，stdout/stderr 写入 logs/backend.log，无控制台窗口。"""
    bun = find_bun_executable()
    if not bun:
        raise FileNotFoundError("找不到 bun.exe（PATH 与 winget 安装目录均未命中）")

    BACKEND_LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
    backend_log = open(BACKEND_LOG_FILE, "ab", buffering=0)
    try:
        proc = subprocess.Popen(
            [bun, "run", "src/index.js"],
            cwd=str(BASE_DIR),
            stdin=subprocess.DEVNULL,
            stdout=backend_log,
            stderr=backend_log,
            creationflags=CREATE_NO_WINDOW,
        )
    finally:
        backend_log.close()

    if not assign_process_to_job(proc):
        log.warning("Job Object 绑定失败；仍会依赖 finally 中的 terminate/taskkill 兜底")
    log.info("Bun 后端已启动 pid=%s exe=%s", proc.pid, bun)
    return proc


def run_taskkill_tree(pid: int) -> None:
    """taskkill /T /F 兜底；输出丢弃且不弹控制台。"""
    if os.name != "nt":
        return
    try:
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
            creationflags=CREATE_NO_WINDOW,
            timeout=5,
            check=False,
        )
    except Exception:
        log.exception("taskkill 兜底失败 pid=%s", pid)


def stop_backend_process(proc: subprocess.Popen[Any], host: str = HOST, port: int = PORT) -> bool:
    """terminate → 超时 taskkill 进程树 → 等端口释放。返回是否清理干净。"""
    if proc.poll() is None:
        try:
            proc.terminate()
        except Exception:
            log.exception("terminate Bun 子进程失败 pid=%s", proc.pid)
        try:
            proc.wait(timeout=BACKEND_STOP_TIMEOUT)
        except subprocess.TimeoutExpired:
            log.warning("Bun 子进程 %.1fs 内未退出，执行 taskkill /T /F pid=%s", BACKEND_STOP_TIMEOUT, proc.pid)
            run_taskkill_tree(proc.pid)
            try:
                proc.wait(timeout=BACKEND_STOP_TIMEOUT)
            except subprocess.TimeoutExpired:
                log.error("taskkill 后 Bun 子进程仍未退出 pid=%s", proc.pid)

    process_gone = proc.poll() is not None
    port_free = wait_port_free(host, port, timeout=PORT_RELEASE_TIMEOUT)
    log.info("Bun 后端清理结果 pid=%s process_gone=%s port_free=%s", proc.pid, process_gone, port_free)
    return process_gone and port_free


# =====================================================================
# 原生窗口（pywebview → Edge WebView2）
# =====================================================================
def _apply_window_icon(window: Any) -> None:
    """尽力把窗口/任务栏图标换成 app.ico（WinForms Icon）；失败仅记日志。"""
    if not ICON_FILE.is_file():
        return
    try:
        shown = getattr(getattr(window, "events", None), "shown", None)
        if shown is not None:
            shown.wait(10.0)
        time.sleep(0.3)
        native = getattr(window, "native", None)
        if native is None:
            log.warning("窗口 native 尚未就绪，跳过图标设置")
            return
        from System import Func, Type
        from System.Drawing import Icon

        icon = Icon(str(ICON_FILE))

        def _set() -> None:
            native.Icon = icon

        try:
            native.Invoke(Func[Type](_set))
        except Exception:
            log.warning("Invoke 设置图标失败，改为直接赋值")
            _set()
        log.info("窗口图标已设置: %s", ICON_FILE)
    except Exception:
        log.exception("设置窗口图标失败（忽略，使用默认图标）")


def _install_close_guard(window: Any) -> None:
    """避免 WebView2 初始化竞态：页面尚未加载完时收到 WM_CLOSE，先取消并在就绪后自动补关闭。"""
    force_close = threading.Event()
    destroy_started = threading.Event()

    def _deferred_destroy() -> None:
        loaded = window.events.loaded.wait(6.0)
        if not loaded:
            log.warning("页面 loaded 事件 6s 内未触发，仍按用户关闭请求强制关闭窗口")
        force_close.set()
        try:
            window.destroy()
        except Exception:
            log.exception("延迟关闭窗口失败")

    def _on_closing() -> bool:
        if force_close.is_set() or window.events.loaded.is_set():
            return True
        if not destroy_started.is_set():
            destroy_started.set()
            threading.Thread(target=_deferred_destroy, name="team-mailbox-close-guard", daemon=True).start()
        log.info("页面加载尚未完成，暂缓本次关闭；加载完成后会自动关闭")
        return False

    window.events.closing += _on_closing


def run_webview(url: str) -> bool:
    """打开原生窗口并阻塞到窗口关闭。pywebview 不可用/初始化失败返回 False。"""
    try:
        import webview
    except Exception:
        log.exception("导入 pywebview 失败，回退默认浏览器")
        return False
    try:
        window = webview.create_window(
            WINDOW_TITLE,
            url,
            width=WINDOW_WIDTH,
            height=WINDOW_HEIGHT,
            min_size=WINDOW_MIN_SIZE,
            resizable=True,
            background_color="#f5f7fb",
        )
        _install_close_guard(window)
        webview.start(
            _apply_window_icon,
            (window,),
            gui="edgechromium",
            icon=str(ICON_FILE) if ICON_FILE.is_file() else None,
        )
        return True
    except Exception:
        log.exception("pywebview 初始化/运行失败，回退默认浏览器")
        return False


# =====================================================================
# 入口
# =====================================================================
def main() -> int:
    _ensure_pythonw_streams()
    _setup_logging()
    url = f"http://{HOST}:{PORT}/"
    backend_proc: Optional[subprocess.Popen[Any]] = None
    log.info("desktop_app 启动 pid=%s exe=%s", os.getpid(), sys.executable)

    is_first, already = acquire_single_instance()
    if not is_first or already:
        focused = focus_existing_window(WINDOW_TITLE)
        log.info(
            "已有桌面实例在运行（mutex=%s），%s，退出 0",
            MUTEX_NAME,
            "已唤起已有窗口到前台" if focused else "未找到标题为 %s 的窗口" % WINDOW_TITLE,
        )
        return 0

    state = probe_backend(HOST, PORT)
    if state == PROBE_FOREIGN:
        message = f"端口 {HOST}:{PORT} 已被其它程序占用，团队邮箱管家无法启动。请关闭占用该端口的程序后重试。"
        log.error("端口 %s:%s 已被其它程序占用（非自家页面/API 特征），退出 2", HOST, PORT)
        show_error_messagebox(message)
        return 2
    if state == PROBE_OURS:
        log.info("检测到已有团队邮箱管家后端，直接复用；关窗不会停止该后端")
    else:
        log.info("端口 %s:%s 未监听，启动 Bun 后端子进程", HOST, PORT)
        try:
            backend_proc = start_backend_process()
        except Exception:
            log.exception("Bun 后端启动失败，退出 1")
            return 1
        if not wait_backend_ready(backend_proc, HOST, PORT):
            log.error("Bun 后端 %.0fs 内未就绪，清理并退出 1", BACKEND_START_TIMEOUT)
            stop_backend_process(backend_proc, HOST, PORT)
            backend_proc = None
            return 1
        log.info("Bun 后端已就绪 pid=%s addr=%s:%s", backend_proc.pid, HOST, PORT)

    try:
        ok = run_webview(url)
        if ok:
            log.info("窗口已关闭，desktop_app 退出 pid=%s", os.getpid())
            return 0

        log.warning("原生窗口不可用，回退默认浏览器打开 %s", url)
        try:
            webbrowser.open(url)
        except Exception:
            log.exception("webbrowser.open 失败")

        if backend_proc is not None:
            log.info("回退模式：保持 Bun 后端运行，直到本进程或后端被结束")
            try:
                while backend_proc.poll() is None:
                    time.sleep(1.0)
            except KeyboardInterrupt:
                pass
        log.info("desktop_app 退出 pid=%s（回退浏览器）", os.getpid())
        return 0
    finally:
        if backend_proc is not None:
            stopped = stop_backend_process(backend_proc, HOST, PORT)
            if not stopped:
                log.error("Bun 后端或端口 %s:%s 未能完全清理", HOST, PORT)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as exc:
        write_fatal_log(repr(exc))
        sys.exit(1)
