#!/usr/bin/env python3
"""Batch-2 before/after specimen sheets, rendered locally with PIL
from the exact identity tokens/geometry in code. These are NOT
browser/device captures (blocked in this environment; see README).
Same layout/data both sides; only the design values change."""
from PIL import Image, ImageDraw, ImageFont
import os

ROOT = os.path.join(os.path.dirname(__file__), "..", "..", "..", "..")
FONTS = os.path.join(ROOT, "mobile", "assets", "fonts")
OUT = os.path.dirname(__file__)

def font(name, size):
    return ImageFont.truetype(os.path.join(FONTS, name), size)

H = lambda s: font("ReadexPro_700Bold.ttf", s)
B = lambda s: font("IBMPlexSansArabic_400Regular.ttf", s)
BB = lambda s: font("IBMPlexSansArabic_700Bold.ttf", s)

LIGHT = dict(bg="#F5F5F7", surface="#FFFFFF", text="#161616", muted="#5F5F66",
             border="#E5E5EA", primary="#FF6A00", strong="#C24E00",
             tint="#FFB88A", catbg="#FFF1E6", lime="#C6F432", notify="#F4544A",
             secondary="#161616", secondary_fg="#FFFFFF")
DARK = dict(bg="#0F0F10", surface="#1C1C1E", text="#F5F5F7", muted="#A1A1A8",
            border="#2C2C2E", primary="#FF7A1A", strong="#FF7A1A",
            tint="#7A3D12", catbg="#2A1A0E", lime="#C6F432", notify="#F4544A",
            secondary="#F5F5F7", secondary_fg="#161616")

def rr(d, box, r, **kw):
    d.rounded_rectangle(box, radius=r, **kw)

def mark(d, x, y, s, bag):
    d.arc([x + s*0.32, y + s*0.08, x + s*0.68, y + s*0.44], 180, 360,
          fill=bag, width=max(2, int(s*0.09)))
    rr(d, [x + s*0.08, y + s*0.30, x + s*0.92, y + s*0.96], int(s*0.18), fill=bag)
    for cx, cy, c in [(0.38, 0.72, "#FFFFFF"), (0.62, 0.72, "#FFFFFF"), (0.50, 0.51, "#161616")]:
        r = s * 0.09
        d.ellipse([x + s*cx - r, y + s*cy - r, x + s*cx + r, y + s*cy + r], fill=c)

def after_phone(t, rtl=True, label=""):
    W, Ht = 360, 740
    img = Image.new("RGB", (W, Ht), t["bg"])
    d = ImageDraw.Draw(img, "RGBA")
    # header: mark + name + login, search below
    if rtl:
        mark(d, W - 50, 14, 36, t["primary"])
        d.text((W - 58, 20), "شاري", font=H(19), fill=t["text"], anchor="ra")
        rr(d, [14, 14, 74, 62], 24, fill=t["primary"])
        d.text((44, 38), "دخول", font=BB(14), fill="#161616", anchor="mm")
    else:
        mark(d, 14, 14, 36, t["primary"])
        d.text((58, 20), "Shaary", font=H(19), fill=t["text"], anchor="la")
        rr(d, [W - 84, 14, W - 14, 62], 24, fill=t["primary"])
        d.text((W - 49, 38), "Sign in", font=BB(14), fill="#161616", anchor="mm")
    rr(d, [14, 70, W - 14, 118], 24, fill=t["surface"], outline=t["border"])
    d.text((W - 30 if rtl else 30, 94), "ابحث..." if rtl else "Search...",
           font=B(15), fill=t["muted"], anchor="rm" if rtl else "lm")
    # carousel (lime post card) 148 tall radius 22 + dots
    rr(d, [14, 130, W - 14, 278], 22, fill=t["lime"])
    d.text((W - 34 if rtl else 34, 168), "أضف إعلانك" if rtl else "Add your listing",
           font=H(24), fill="#161616", anchor="ra" if rtl else "la")
    rr(d, [W - 154, 216, W - 34, 260] if rtl else [34, 216, 154, 260], 22, outline="#161616", width=1)
    d.text((W - 94 if rtl else 94, 238), "+ أنشر مجاناً" if rtl else "+ Post free",
           font=BB(13), fill="#161616", anchor="mm")
    for i, wdt in enumerate([20, 8, 8]):
        x = W//2 - 24 + i * 18
        rr(d, [x, 288, x + wdt, 296], 4, fill=t["strong"] if i == 0 else t["border"])
    # categories 4/row, 64 squares radius 22 on catbg, two-tone glyphs
    d.text((W - 14 if rtl else 14, 312), "الأقسام" if rtl else "Categories",
           font=H(19), fill=t["text"], anchor="ra" if rtl else "la")
    names = ["سيارات", "عقارات", "جوالات", "أثاث"] if rtl else ["Cars", "Real estate", "Phones", "Furniture"]
    for i in range(4):
        cx = W - 14 - 38 - i * 84 if rtl else 14 + 38 + i * 84
        rr(d, [cx - 32, 344, cx + 32, 408], 22, fill=t["catbg"])
        # simple two-tone shape
        rr(d, [cx - 16, 366, cx + 16, 392], 6, fill=t["primary"])
        rr(d, [cx - 10, 356, cx + 10, 370], 4, fill=t["tint"])
        d.text((cx, 416), names[i], font=BB(13), fill=t["text"], anchor="ma")
    # chips
    chips = ["صفقات اليوم", "مزادات", "قصص", "الخريطة"] if rtl else ["Deals", "Auctions", "Stories", "Map"]
    x = W - 14 if rtl else 14
    for c in chips:
        wdt = 26 + len(c) * 7
        box = [x - wdt, 452, x, 500] if rtl else [x, 452, x + wdt, 500]
        rr(d, box, 24, fill=t["surface"], outline=t["border"])
        d.text(((box[0] + box[2])//2, 476), c, font=BB(13), fill=t["text"], anchor="mm")
        x += (-wdt - 8) if rtl else (wdt + 8)
    # nearby empty
    d.text((W - 14 if rtl else 14, 516), "قريب منك" if rtl else "Near you",
           font=H(19), fill=t["text"], anchor="ra" if rtl else "la")
    rr(d, [14, 548, W - 14, 648], 20, fill=t["surface"], outline=t["border"])
    d.text((W//2, 572), "كن أول من يعلن في مدينتك" if rtl else "Be the first to post in your city",
           font=H(17), fill=t["text"], anchor="ma")
    rr(d, [W//2 - 62, 600, W//2 + 62, 640], 20, fill=t["lime"])
    d.text((W//2, 620), "+ أضف إعلانك" if rtl else "+ Add listing",
           font=BB(13), fill="#161616", anchor="mm")
    # floating bar: margin 12, h 68, radius 30, surface 82%
    surf = tuple(int(t["surface"][i:i+2], 16) for i in (1, 3, 5)) + (209,)
    rr(d, [12, Ht - 80, W - 12, Ht - 12], 30, fill=surf, outline=t["border"])
    tabs = ["الرئيسية", "قصص", "", "رسائلي", "حسابي"] if rtl else ["Home", "Stories", "", "Messages", "Account"]
    for i, name in enumerate(tabs):
        if not name:
            continue
        cx = 12 + (i + 0.5) * (W - 24) / 5
        if rtl:
            cx = W - cx
        active = i == 0
        col = t["strong"] if active else t["muted"]
        if active:
            rr(d, [cx - 16, Ht - 72, cx + 16, Ht - 44], 14, fill=t["catbg"])
        d.ellipse([cx - 7, Ht - 66, cx + 7, Ht - 52], outline=col, width=2)
        d.text((cx, Ht - 40), name, font=BB(11), fill=col, anchor="ma")
        if i == 3:  # unread badge, black text
            bx = cx + 12
            d.ellipse([bx - 10, Ht - 74, bx + 10, Ht - 54], fill=t["notify"])
            d.text((bx, Ht - 64), "3", font=BB(11), fill="#161616", anchor="mm")
    # add capsule 52x76 protruding 24, 7 ring in bg
    rr(d, [W//2 - 33, Ht - 111, W//2 + 33, Ht - 4], 33, fill=t["bg"])
    rr(d, [W//2 - 26, Ht - 104, W//2 + 26, Ht - 28], 26, fill=t["lime"])
    d.text((W//2, Ht - 92), "+", font=H(22), fill="#161616", anchor="ma")
    d.text((W//2, Ht - 62), "أضف" if rtl else "Add", font=BB(11), fill="#161616", anchor="ma")
    d.text((W//2, Ht - 48), "إعلان" if rtl else "listing", font=BB(11), fill="#161616", anchor="ma")
    if label:
        d.text((W//2, Ht - 2), label, font=B(9), fill=t["muted"], anchor="ms")
    return img

def before_phone():
    W, Ht = 360, 740
    img = Image.new("RGB", (W, Ht), "#F5F5F7")
    d = ImageDraw.Draw(img, "RGBA")
    # old header: primary-orange bar, inline search, lang/theme buttons
    d.rectangle([0, 0, W, 64], fill="#FF6A00")
    mark(d, W - 48, 14, 36, "#161616")
    rr(d, [86, 10, W - 58, 54], 22, fill="#FFFFFF")
    d.text((W - 72, 32), "ابحث...", font=B(13), fill="#5F5F66", anchor="rm")
    for i in range(2):
        d.ellipse([14 + i * 40, 14, 48 + i * 40, 48], outline="#FFFFFF", width=2)
    # old navy hero with claim
    rr(d, [12, 76, W - 12, 236], 24, fill="#1A2952")
    d.text((W - 28, 104), "بيع، اشترِ، استأجر، وظّف", font=H(22), fill="#FFFFFF", anchor="ra")
    d.text((W - 28, 146), "أكبر سوق رقمي للخليج العربي", font=B(12), fill="#C9C9D1", anchor="ra")
    rr(d, [W - 148, 180, W - 28, 216], 18, fill="#FF6A00")
    d.text((W - 88, 198), "أنشر مجاناً", font=BB(12), fill="#161616", anchor="mm")
    # quick tiles
    for i in range(5):
        x = 12 + i * 69
        rr(d, [x, 250, x + 61, 322], 16, fill="#FFFFFF", outline="#E5E5EA")
        d.ellipse([x + 18, 262, x + 43, 287], outline="#FF6A00", width=2)
    # categories old
    d.text((W - 12, 338), "الأقسام", font=H(18), fill="#161616", anchor="ra")
    for i in range(4):
        cx = W - 12 - 38 - i * 84
        rr(d, [cx - 36, 372, cx + 36, 448], 16, fill="#FFFFFF", outline="#E5E5EA")
        d.ellipse([cx - 12, 390, cx + 12, 414], outline="#FF6A00", width=2)
    # old full-width bar with notch fab
    d.rectangle([0, Ht - 54, W, Ht], fill="#FFFFFF")
    d.line([0, Ht - 54, W, Ht - 54], fill="#E5E5EA")
    rr(d, [W//2 - 34, Ht - 92, W//2 + 34, Ht - 18], 34, fill="#B7F20A")
    d.text((W//2, Ht - 80), "+", font=H(20), fill="#062C1F", anchor="ma")
    d.text((W//2, Ht - 46), "أضف إعلان", font=BB(11), fill="#062C1F", anchor="ma")
    for i, name in enumerate(["الرئيسية", "قصص", "", "رسائلي", "حسابي"]):
        if not name:
            continue
        cx = W - (12 + (i + 0.5) * (W - 24) / 5)
        d.text((cx, Ht - 24), name, font=BB(11), fill="#5F5F66", anchor="ma")
    return img

def after_desktop(t):
    W, Ht = 1280, 800
    img = Image.new("RGB", (W, Ht), t["bg"])
    d = ImageDraw.Draw(img, "RGBA")
    mark(d, W - 60, 16, 36, t["primary"])
    d.text((W - 68, 22), "شاري", font=H(19), fill=t["text"], anchor="ra")
    rr(d, [420, 14, 1040, 62], 24, fill=t["surface"], outline=t["border"])
    d.text((1024, 38), "ابحث...", font=B(15), fill=t["muted"], anchor="rm")
    for i, name in enumerate(["قصص", "رسائلي", "حسابي"]):
        d.text((360 - i * 90, 38), name, font=BB(14), fill=t["text"], anchor="mm")
    rr(d, [24, 14, 140, 62], 24, fill=t["lime"])
    d.text((82, 38), "+ أضف إعلان", font=BB(14), fill="#161616", anchor="mm")
    d.line([0, 76, W, 76], fill=t["border"])
    rr(d, [24, 96, W - 24, 244], 22, fill=t["lime"])
    d.text((W - 56, 140), "أضف إعلانك", font=H(24), fill="#161616", anchor="ra")
    d.text((W - 24, 276), "الأقسام", font=H(19), fill=t["text"], anchor="ra")
    for i in range(8):
        cx = W - 24 - 70 - i * 152
        rr(d, [cx - 32, 308, cx + 32, 372], 22, fill=t["catbg"])
        rr(d, [cx - 16, 330, cx + 16, 356], 6, fill=t["primary"])
        rr(d, [cx - 10, 320, cx + 10, 334], 4, fill=t["tint"])
    d.text((W - 24, 420), "قريب منك", font=H(19), fill=t["text"], anchor="ra")
    for r in range(2):
        for i in range(5):
            x = W - 24 - 232 - i * 248
            y = 456 + r * 168
            rr(d, [x, y, x + 232, y + 152], 20, fill=t["surface"], outline=t["border"])
            rr(d, [x + 8, y + 8, x + 224, y + 100], 14, fill=t["catbg"])
    return img

if __name__ == "__main__":
    before_phone().save(os.path.join(OUT, "before", "home-360-light-rtl.png"))
    after_phone(LIGHT, True).save(os.path.join(OUT, "after", "home-360-light-rtl.png"))
    after_phone(DARK, True).save(os.path.join(OUT, "after", "home-360-dark-rtl.png"))
    after_phone(LIGHT, False).save(os.path.join(OUT, "after", "home-360-light-ltr.png"))
    after_desktop(LIGHT).save(os.path.join(OUT, "after", "home-1280-light-rtl.png"))
    print("specimens written")
