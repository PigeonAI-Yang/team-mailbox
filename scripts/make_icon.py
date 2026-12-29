"""生成团队邮箱管家 app.ico（纯 Pillow 自绘，无外部素材）。"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

BASE_DIR = Path(__file__).resolve().parents[1]
OUT_FILE = BASE_DIR / "app.ico"
ICON_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]


def lerp(a: int, b: int, t: float) -> int:
    return int(round(a + (b - a) * t))


def blend(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(lerp(c1[i], c2[i], t) for i in range(3))


def build_icon(canvas: int = 1024) -> Image.Image:
    """绘制深蓝圆角方块 + 浅色信封，使用大画布后由 ICO 多尺寸缩放。"""
    top = (31, 91, 190)
    bottom = (15, 45, 115)

    gradient = Image.new("RGB", (canvas, canvas), bottom)
    px = gradient.load()
    for y in range(canvas):
        color = blend(top, bottom, y / max(1, canvas - 1))
        for x in range(canvas):
            # 左上角一点径向提亮，避免纯色死板的方块感
            dx = x / canvas
            dy = y / canvas
            lift = max(0.0, 1.0 - (dx * dx + dy * dy) ** 0.5) * 0.13
            px[x, y] = blend(color, (86, 145, 255), lift)

    mask = Image.new("L", (canvas, canvas), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle((0, 0, canvas - 1, canvas - 1), radius=int(canvas * 0.20), fill=255)

    icon = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    icon.paste(gradient.convert("RGBA"), (0, 0), mask)

    layer = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)

    # 信封投影
    shadow_box = (190, 366, 834, 718)
    draw.rounded_rectangle(shadow_box, radius=68, fill=(3, 16, 42, 92))

    # 信封主体
    body = (172, 330, 816, 678)
    draw.rounded_rectangle(body, radius=62, fill=(248, 252, 255, 255))

    # 信封上盖与折线：线条粗一点，缩到 16px 仍能读出“信封”
    flap_fill = (224, 239, 255, 255)
    line = (38, 86, 166, 255)
    draw.polygon([(176, 342), (812, 342), (494, 552)], fill=flap_fill)
    draw.line([(188, 356), (494, 558), (800, 356)], fill=line, width=28, joint="curve")
    draw.line([(196, 654), (424, 492)], fill=line, width=22)
    draw.line([(792, 654), (564, 492)], fill=line, width=22)

    # 右下角小青绿圆点，表达“有新验证码/邮件”
    dot_center = (742, 604)
    dot_r = 58
    draw.ellipse(
        (dot_center[0] - dot_r, dot_center[1] - dot_r, dot_center[0] + dot_r, dot_center[1] + dot_r),
        fill=(42, 196, 158, 255),
        outline=(248, 252, 255, 255),
        width=12,
    )
    draw.line([(714, 604), (735, 625), (773, 580)], fill=(255, 255, 255, 255), width=18, joint="curve")

    icon.alpha_composite(layer)

    # 外缘细高光，让深色方块在浅色任务栏上边界更清楚
    edge = ImageDraw.Draw(icon)
    edge.rounded_rectangle((5, 5, canvas - 6, canvas - 6), radius=int(canvas * 0.195), outline=(255, 255, 255, 58), width=8)
    return icon


def main() -> None:
    icon = build_icon()
    icon.save(OUT_FILE, format="ICO", sizes=ICON_SIZES)
    print(f"written {OUT_FILE} sizes={ICON_SIZES}")


if __name__ == "__main__":
    main()
