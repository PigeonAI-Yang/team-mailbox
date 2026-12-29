"""桌面端 pywebview 原生窗口。"""
from __future__ import annotations

import threading
import time
from typing import Any

from desktop_config import ICON_FILE, WINDOW_HEIGHT, WINDOW_MIN_SIZE, WINDOW_TITLE, WINDOW_WIDTH
from desktop_logging import log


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
