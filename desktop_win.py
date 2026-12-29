"""桌面端 Windows 原生能力封装。"""
from __future__ import annotations

import os
import subprocess
from typing import Any, Optional

from desktop_config import (
    CREATE_NO_WINDOW,
    ERROR_ALREADY_EXISTS,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    MUTEX_NAME,
    SW_RESTORE,
    WINDOW_TITLE,
    JobObjectExtendedLimitInformation,
)
from desktop_logging import log

# 模块级持有 Mutex / Job Object 句柄，直到进程结束（防止被 GC 或提前 CloseHandle）。
_mutex_handle: Any = None
_job_handle: Any = None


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
