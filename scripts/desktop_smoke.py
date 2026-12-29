"""Windows 桌面壳两轮自动化冒烟：冷启动正常关窗、未加载完立即关窗。"""
from __future__ import annotations

import ctypes
import os, subprocess, sys, time
import urllib.request
from ctypes import wintypes
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from _desktop_smoke_lib import (
    DbSnapshot,
    backend_pids,
    kill_tree,
    log_size,
    port_owner,
    read_log_from,
    residual_buns,
    tcp_open,
)

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
PORT = 8788
TITLE = "团队邮箱管家"
WM_CLOSE = 0x0010


class Smoke:
    def __init__(self) -> None:
        self.failures = 0
        self.proc: subprocess.Popen[bytes] | None = None
        if os.name == "nt":
            self.user32 = ctypes.WinDLL("user32", use_last_error=True)
            self.user32.FindWindowW.restype = wintypes.HWND
            self.user32.FindWindowW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR]
            self.user32.PostMessageW.restype = wintypes.BOOL
            self.user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        else:
            self.user32 = None

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        print(f"{'OK' if ok else 'FAIL'} {name}" + (f" — {detail}" if detail else ""), flush=True)
        if not ok:
            self.failures += 1
        return ok

    def find_window(self) -> int:
        return int(self.user32.FindWindowW(None, TITLE) or 0) if self.user32 is not None else 0

    def prepare(self, round_name: str) -> bool:
        ok = self.check(f"{round_name} 8788 初始无监听", not tcp_open())
        return self.check(f"{round_name} 无既有桌面窗口", self.find_window() == 0) and ok

    def wait_window(self, timeout: float) -> int:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            hwnd = self.find_window()
            if hwnd:
                return hwnd
            if self.proc is not None and self.proc.poll() is not None:
                return 0
            time.sleep(0.15)
        return 0

    def fetch(self, path: str) -> tuple[int, bytes]:
        with urllib.request.urlopen(f"http://{HOST}:{PORT}{path}", timeout=4) as response:
            return int(response.status), response.read(65536)

    def clean_state(self, log_offset: int, timeout: float) -> dict[str, object]:
        deadline = time.monotonic() + timeout
        while True:
            text = read_log_from(log_offset)
            pids = backend_pids(text)
            roots = {self.proc.pid} | pids if self.proc is not None else pids
            buns = residual_buns(roots)
            state = {
                "process_exited": self.proc is not None and self.proc.poll() is not None,
                "window_gone": self.find_window() == 0,
                "port_free": not tcp_open(),
                "buns": buns,
                "backend_pids": pids,
            }
            if state["process_exited"] and state["window_gone"] and state["port_free"] and not buns:
                return state
            if time.monotonic() >= deadline:
                return state
            time.sleep(0.2)

    def launch(self) -> int:
        self.proc = subprocess.Popen(
            [sys.executable, "desktop_app.py"],
            cwd=str(ROOT),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        return self.proc.pid

    def cleanup(self, log_offset: int) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.kill()
            try:
                self.proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                kill_tree(self.proc.pid)
        pids = backend_pids(read_log_from(log_offset))
        roots = {self.proc.pid} | pids if self.proc is not None else pids
        for pid in residual_buns(roots):
            kill_tree(pid)
        if tcp_open():
            owner = port_owner()
            if owner and owner != os.getpid():
                kill_tree(owner)
        if self.proc is not None:
            try:
                self.proc.communicate(timeout=1)
            except (subprocess.TimeoutExpired, ValueError):
                pass
        self.proc = None

    def close_and_check(self, name: str, hwnd: int, offset: int, timeout: float) -> None:
        self.user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
        state = self.clean_state(offset, timeout)
        detail = f"state={state}"
        label = "关窗后" if timeout < 25 else "立即关窗后"
        self.check(f"{name} {label} {timeout:.0f}s 内进程退出", bool(state["process_exited"]), detail)
        self.check(f"{name} {label}窗口消失", bool(state["window_gone"]), detail)
        self.check(f"{name} {label}端口释放", bool(state["port_free"]), detail)
        self.check(f"{name} 无残留 bun 子进程", not state["buns"], detail)

    def round_one(self) -> bool:
        name = "第1轮"
        before = self.failures
        if not self.prepare(name):
            return False
        offset = log_size()
        try:
            pid = self.launch()
            hwnd = self.wait_window(20.0)
            self.check(f"{name} 20s 内找到桌面窗口", hwnd != 0, f"pid={pid} hwnd={hwnd}")
            if hwnd:
                try:
                    root_status, root_body = self.fetch("/")
                    self.check(f"{name} GET / 200 且含页面标题", root_status == 200 and TITLE.encode() in root_body, f"status={root_status}")
                except Exception as exc:
                    self.check(f"{name} GET / 200 且含页面标题", False, type(exc).__name__)
                try:
                    api_status, _ = self.fetch("/api/accounts")
                    self.check(f"{name} GET /api/accounts 200", api_status == 200, f"status={api_status}")
                except Exception as exc:
                    self.check(f"{name} GET /api/accounts 200", False, type(exc).__name__)
                self.close_and_check(name, hwnd, offset, 20.0)
                text = read_log_from(offset)
                self.check(f"{name} 日志含正常退出", "窗口已关闭，desktop_app 退出" in text)
                self.check(f"{name} 日志含后端清理成功", "process_gone=True port_free=True" in text)
        except Exception as exc:
            self.check(f"{name} 执行异常", False, repr(exc))
        finally:
            self.cleanup(offset)
        return self.failures == before

    def round_two(self) -> bool:
        name = "第2轮"
        before = self.failures
        if not self.prepare(name):
            return False
        offset = log_size()
        try:
            pid = self.launch()
            hwnd = self.wait_window(20.0)
            self.check(f"{name} 20s 内找到桌面窗口", hwnd != 0, f"pid={pid} hwnd={hwnd}")
            if hwnd:
                self.close_and_check(name, hwnd, offset, 25.0)
                text = read_log_from(offset)
                bad_log = "Traceback" in text or " ERROR " in text or " FATAL " in text
                self.check(f"{name} 日志无异常或错误", not bad_log)
                if "暂缓本次关闭" in text:
                    print(f"OK {name} 覆盖到暂缓关闭路径", flush=True)
                else:
                    print(f"OK {name} 页面已足够快，走直接关闭路径", flush=True)
        except Exception as exc:
            self.check(f"{name} 执行异常", False, repr(exc))
        finally:
            self.cleanup(offset)
        return self.failures == before

    def run(self) -> int:
        if os.name != "nt":
            self.check("仅支持 Windows", False)
            return 1
        try:
            import webview
            self.check("pywebview 可导入", True)
        except Exception as exc:
            self.check("pywebview 可导入", False, repr(exc))
            return 1
        snapshot = DbSnapshot()
        snapshot.capture()
        try:
            first = self.round_one()
            second = self.round_two()
        finally:
            snapshot.restore()
        self.check("结束时 8788 无监听", not tcp_open())
        self.check("SQLite 文件内容未被改动", snapshot.unchanged())
        passed = first and second and self.failures == 0
        print("DESKTOP_SMOKE_PASS" if passed else "DESKTOP_SMOKE_FAIL", flush=True)
        return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(Smoke().run())
