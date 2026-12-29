"""desktop_smoke.py 的进程、端口、日志和 SQLite 快照辅助。"""
from __future__ import annotations

import ctypes
import os
import re
import socket
import subprocess
from ctypes import wintypes
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
PORT = 8788
LOG_FILE = ROOT / "logs" / "desktop.log"
DB_FILES = [
    ROOT / "data" / "team-mailbox.sqlite",
    ROOT / "data" / "team-mailbox.sqlite-shm",
    ROOT / "data" / "team-mailbox.sqlite-wal",
    ROOT / "data" / "team-mailbox.sqlite-journal",
]


def tcp_open(timeout: float = 0.3) -> bool:
    try:
        with socket.create_connection((HOST, PORT), timeout=timeout):
            return True
    except OSError:
        return False


def log_size() -> int:
    try:
        return LOG_FILE.stat().st_size
    except OSError:
        return 0


def read_log_from(offset: int) -> str:
    try:
        with open(LOG_FILE, "rb") as fh:
            fh.seek(offset)
            return fh.read().decode("utf-8", errors="replace")
    except OSError:
        return ""


def backend_pids(text: str) -> set[int]:
    return {int(match) for match in re.findall(r"Bun 后端已启动 pid=(\d+)", text)}


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


def process_rows() -> list[dict[str, object]]:
    if os.name != "nt":
        return []
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    snap = kernel32.CreateToolhelp32Snapshot(2, 0)
    if not snap or int(snap) == -1:
        return []
    entry = PROCESSENTRY32W()
    entry.dwSize = ctypes.sizeof(entry)
    rows: list[dict[str, object]] = []
    try:
        ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
        while ok:
            rows.append({"pid": int(entry.th32ProcessID), "ppid": int(entry.th32ParentProcessID), "name": entry.szExeFile})
            ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snap)
    return rows


def residual_buns(roots: set[int]) -> list[int]:
    rows = process_rows()
    family = set(roots)
    changed = True
    while changed:
        changed = False
        for row in rows:
            pid = int(row["pid"])
            if int(row["ppid"]) in family and pid not in family:
                family.add(pid)
                changed = True
    return sorted(int(row["pid"]) for row in rows if str(row["name"]).lower() in {"bun", "bun.exe"} and int(row["pid"]) in family)


def port_owner() -> int:
    try:
        result = subprocess.run(["netstat", "-ano", "-p", "tcp"], capture_output=True, text=True, timeout=5, check=False)
    except (OSError, subprocess.TimeoutExpired):
        return 0
    for line in result.stdout.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[3].upper() == "LISTENING":
            host, _, port = parts[1].rpartition(":")
            if port == str(PORT) and host.strip("[]") in {HOST, "0.0.0.0", "::1"}:
                try:
                    return int(parts[4])
                except ValueError:
                    return 0
    return 0


def kill_tree(pid: int) -> None:
    subprocess.run(
        ["taskkill", "/PID", str(pid), "/T", "/F"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        timeout=5,
        check=False,
    )


class DbSnapshot:
    def __init__(self) -> None:
        self.original: dict[Path, bytes | None] = {}

    def capture(self) -> None:
        for path in DB_FILES:
            self.original[path] = path.read_bytes() if path.is_file() else None

    def restore(self) -> None:
        for path, data in self.original.items():
            try:
                if data is None:
                    path.unlink(missing_ok=True)
                elif not path.is_file() or path.read_bytes() != data:
                    tmp = path.with_name(path.name + ".smoke-tmp")
                    tmp.write_bytes(data)
                    os.replace(tmp, path)
            except OSError:
                pass

    def unchanged(self) -> bool:
        try:
            return all((path.read_bytes() if path.is_file() else None) == data for path, data in self.original.items())
        except OSError:
            return False
