"""桌面端共享常量。"""
from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent

WINDOW_TITLE = "团队邮箱管家"
WINDOW_WIDTH = 1280
WINDOW_HEIGHT = 860
WINDOW_MIN_SIZE = (960, 640)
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
