"""桌面端日志初始化与 pythonw 流保护。"""
from __future__ import annotations

import logging
import os
import sys
import time

from desktop_config import LOG_FILE

log = logging.getLogger("team_mailbox.desktop")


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
