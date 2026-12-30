#!/usr/bin/env python3
"""Generate Shaary brand assets from the mark geometry in
docs/design/shaary-mark-orange.svg / shaary-mark-white.svg.

Drawn with PIL at 4x supersampling (no external tools). Safe margins:
maskable/adaptive keep the mark inside the central 60% so platform
masks never crop it. Small sizes (<=48px) use the simplified mark
(bag + single dot) because the three dots merge at 16px.

Outputs: web favicon/apple/OG/manifest icons + mobile
icon/adaptive/splash/favicon. Run: python3 tools/generate_brand_assets.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
ORANGE = (255, 106, 0, 255)
BLACK = (22, 22, 22, 255)
WHITE = (255, 255, 255, 255)
OFFWHITE = (245, 245, 247, 255)
LIME = (198, 244, 50, 255)
SS = 4  # supersample factor


def draw_mark(size: int, bag=ORANGE, dot_side=WHITE, dot_mid=BLACK,
              simplified: bool = False) -> Image.Image:
    """Mark on transparent background, `size` px square (viewBox 100)."""
    s = size * SS
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    u = s / 100.0
    # Handle: arc stroke (path M32 34V26a18 18 0 0 1 36 0v8, width 9).
    # PIL arc width grows inward from the bbox, so the bbox is the
    # outer edge: center (50,26), outer radius 22.5, stroke 9. The
    # bag drawn next covers the arc ends below y=30 like the SVG.
    d.arc([27.5 * u, 3.5 * u, 72.5 * u, 48.5 * u], start=180, end=360,
          fill=bag, width=int(9 * u))
    # Bag: rect x8 y30 w84 h66 rx18
    d.rounded_rectangle([8 * u, 30 * u, 92 * u, 96 * u], radius=18 * u, fill=bag)
    if simplified:
        r = 13 * u
        d.ellipse([50 * u - r, 63 * u - r, 50 * u + r, 63 * u + r], fill=dot_mid)
    else:
        for cx, cy, color in ((38, 72, dot_side), (62, 72, dot_side),
                              (50, 51, dot_mid)):
            r = 9 * u
            d.ellipse([cx * u - r, cy * u - r, cx * u + r, cy * u + r], fill=color)
    return img.resize((size, size), Image.LANCZOS)


def compose(size, bg, mark_fraction=0.78, simplified=False,
            bag=ORANGE, dot_side=WHITE, dot_mid=BLACK):
    img = Image.new("RGBA", (size, size), bg)
    mark_size = int(size * mark_fraction)
    mark = draw_mark(mark_size, bag, dot_side, dot_mid, simplified)
    offset = (size - mark_size) // 2
    img.alpha_composite(mark, (offset, offset))
    return img


def save(img, rel):
    path = ROOT / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)
    print(rel, img.size)


def main():
    web = "frontend/public"
    # Favicons: simplified at small sizes, full mark from 192.
    save(compose(32, (0, 0, 0, 0), 0.96, simplified=True), f"{web}/favicon-32.png")
    save(compose(192, OFFWHITE, 0.80), f"{web}/favicon-192.png")
    save(compose(512, OFFWHITE, 0.80), f"{web}/favicon-512.png")
    # Maskable: mark inside central 60% safe zone on orange.
    save(compose(512, ORANGE, 0.58, bag=WHITE, dot_side=BLACK, dot_mid=LIME),
         f"{web}/maskable-512.png")
    save(compose(180, OFFWHITE, 0.80), f"{web}/apple-touch-icon.png")
    ico = compose(64, (0, 0, 0, 0), 0.96, simplified=True)
    ico.save(ROOT / web / "favicon.ico",
             sizes=[(16, 16), (32, 32), (48, 48)])
    print(f"{web}/favicon.ico (16/32/48 simplified)")
    save(compose(512, (0, 0, 0, 0), 0.92), f"{web}/logo-shaary.png")

    # OG 1200x630: off-white, mark + wordmark (Readex Pro ttf shipped
    # for mobile; raqm shaping for Arabic).
    og = Image.new("RGBA", (1200, 630), OFFWHITE)
    d = ImageDraw.Draw(og)
    d.rectangle([0, 606, 1200, 630], fill=ORANGE)
    mark = draw_mark(360)
    og.alpha_composite(mark, (110, 135))
    font_path = ROOT / "mobile/assets/fonts/ReadexPro_700Bold.ttf"
    font_ar = ImageFont.truetype(str(font_path), 190)
    font_en = ImageFont.truetype(str(font_path), 64)
    d.text((760, 250), "شاري", font=font_ar, fill=BLACK, anchor="mm")
    d.text((760, 420), "shaary.net", font=font_en, fill=(194, 78, 0, 255),
           anchor="mm")
    save(og.convert("RGB"), f"{web}/og-image.png")

    mob = "mobile/assets"
    # App icon: white mark on orange, generous margin (iOS mask-safe).
    save(compose(1024, ORANGE, 0.66, bag=WHITE, dot_side=BLACK, dot_mid=LIME),
         f"{mob}/icon.png")
    # Adaptive foreground: transparent, mark in central safe zone;
    # backgroundColor #FF6A00 in app.json.
    save(compose(1024, (0, 0, 0, 0), 0.58, bag=WHITE, dot_side=BLACK,
                 dot_mid=LIME), f"{mob}/adaptive-icon.png")
    save(compose(48, (0, 0, 0, 0), 0.96, simplified=True), f"{mob}/favicon.png")
    # Splash 1284x2778: off-white, centered mark + wordmark.
    splash = Image.new("RGBA", (1284, 2778), OFFWHITE)
    mark = draw_mark(520)
    splash.alpha_composite(mark, ((1284 - 520) // 2, 1050))
    d = ImageDraw.Draw(splash)
    font = ImageFont.truetype(str(font_path), 210)
    d.text((642, 1750), "شاري", font=font, fill=BLACK, anchor="mm")
    save(splash.convert("RGB"), f"{mob}/splash.png")


if __name__ == "__main__":
    main()
