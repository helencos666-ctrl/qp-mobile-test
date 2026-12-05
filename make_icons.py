"""生成图标（深色底 + K线 + 上行折线）。python3 make_icons.py"""
from PIL import Image, ImageDraw
import os
S = 1024
def master(pad=0.0):
    im = Image.new("RGB", (S, S), "#0b0f14")
    d = ImageDraw.Draw(im)
    for y in range(S):  # 竖向渐变
        c = int(11 + 18 * y / S)
        d.line([(0, y), (S, y)], fill=(c, c + 8, c + 18))
    m = S * (0.14 + pad)
    w = S - 2 * m
    candles = [(0.10, .62, .78, .66, .74, 0), (0.28, .50, .70, .56, .66, 0), (0.46, .56, .66, .60, .62, 1),
               (0.64, .36, .56, .40, .52, 0), (0.82, .18, .42, .22, .38, 0)]
    cw = w * 0.11
    for x, hi, lo, a, b, red in candles:
        cx = m + w * x + cw / 2
        col = "#ff5b5b" if red else "#27d17f"
        d.line([(cx, m + w * hi * 1.0 - w * 0.0), (cx, m + w * lo)], fill=col, width=int(S * 0.012))
        top, bot = sorted((m + w * a, m + w * b))
        d.rounded_rectangle([cx - cw / 2, top, cx + cw / 2, bot + S * 0.01], radius=int(S * 0.012), fill=col)
    pts = [(m + w * x, m + w * y) for x, y in [(0.05, .86), (.25, .72), (.45, .78), (.65, .50), (.92, .16)]]
    d.line(pts, fill="#ffd27a", width=int(S * 0.028), joint="curve")
    r = S * 0.032
    d.ellipse([pts[-1][0] - r, pts[-1][1] - r, pts[-1][0] + r, pts[-1][1] + r], fill="#ffd27a")
    return im
os.makedirs("static/icons", exist_ok=True)
a = master(0)
for n, s in [("apple-touch-icon.png", 180), ("icon-192.png", 192), ("icon-512.png", 512), ("favicon-32.png", 32)]:
    a.resize((s, s), Image.LANCZOS).save("static/icons/" + n)
master(0.08).resize((512, 512), Image.LANCZOS).save("static/icons/maskable-512.png")
print("ok")
