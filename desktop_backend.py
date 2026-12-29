"""桌面端本机后端探测、Bun 子进程启动与清理。"""
from __future__ import annotations

import http.client
import os
import shutil
import socket
import subprocess
import time
from pathlib import Path
from typing import Any, Optional

from desktop_config import (
    BACKEND_LOG_FILE,
    BACKEND_START_TIMEOUT,
    BACKEND_STOP_TIMEOUT,
    BASE_DIR,
    CREATE_NO_WINDOW,
    HTTP_TIMEOUT,
    PORT_RELEASE_TIMEOUT,
    PROBE_DOWN,
    PROBE_FOREIGN,
    PROBE_OURS,
    PROBE_TIMEOUT,
)
from desktop_logging import log
from desktop_win import assign_process_to_job, run_taskkill_tree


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


def probe_backend(host: str, port: int) -> str:
    """返回 PROBE_DOWN / PROBE_OURS / PROBE_FOREIGN。"""
    if not tcp_open(host, port):
        return PROBE_DOWN
    if is_own_root(fetch_get(host, port, "/")):
        return PROBE_OURS
    if is_own_accounts_api(fetch_get(host, port, "/api/accounts", max_bytes=4096)):
        return PROBE_OURS
    return PROBE_FOREIGN


def wait_backend_ready(proc: subprocess.Popen[Any], host: str, port: int, timeout: float = BACKEND_START_TIMEOUT) -> bool:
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


def stop_backend_process(proc: subprocess.Popen[Any], host: str, port: int) -> bool:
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
