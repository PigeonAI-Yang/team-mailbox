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

import os
import subprocess
import sys
import time
import webbrowser
from typing import Any, Optional

from desktop_backend import probe_backend, start_backend_process, stop_backend_process, wait_backend_ready
from desktop_config import BACKEND_START_TIMEOUT, MUTEX_NAME, PROBE_FOREIGN, PROBE_OURS, WINDOW_TITLE
from desktop_logging import _ensure_pythonw_streams, _setup_logging, log, write_fatal_log
from desktop_win import acquire_single_instance, focus_existing_window, show_error_messagebox
from desktop_window import run_webview

HOST = "127.0.0.1"
PORT = 8788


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
