#!/usr/bin/env python3
"""Batch 3 specimen sheets: search / filters / listing detail / deals.

Rendered locally from the exact identity token + geometry values in
code (batch 1 tokens, batch 3 surfaces). These are specimen sheets,
NOT browser or device captures — see README.md for the blocker.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[4]
OUT = Path(__file__).resolve().parent
FONTS = ROOT / "mobile" / "assets" / "fonts"

LIGHT = dict(bg="#F5F5F7", surface="#FFFFFF", text="#161616", muted="#5F5F66",
             border="#E5E5EA", primary="#FF6A00", on_primary="#161616",
             lime="#C6F432", on_lime="#161616", notify="#F4544A",
             danger="#C62828", success="#1B7F4B", black="#161616", white="#FFFFFF")
DARK = dict(bg="#0F0F10", surface="#1C1C1E", text="#F5F5F7", muted="#A1A1A8",
            border="#2C2C2E", primary="#FF7A1A", on_primary="#161616",
            lime="#C6F432", on_lime="#161616", notify="#F4544A",
            danger="#FF6B6B", success="#4CC38A", black="#161616", white="#FFFFFF")


def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size)


def head(size):
    return font("ReadexPro_700Bold.ttf", size)


def body(size, bold=False):
    return font("IBMPlexSansArabic_700Bold.ttf" if bold else "IBMPlexSansArabic_400Regular.ttf", size)


def rr(d, box, radius, **kw):
    d.rounded_rectangle(box, radius=radius, **kw)


def text_r(d, x, y, s, f, fill):
    d.text((x, y), s, font=f, fill=fill, anchor="ra")


def card(d, x, y, w, pal, price, title, place, featured=False):
    h = int(w * 0.75) + 92
    rr(d, [x, y, x + w, y + h], 20, fill=pal["surface"], outline=pal["border"])
    rr(d, [x, y, x + w, y + int(w * 0.75)], 20, fill=pal["border"])
    d.rectangle([x, y + int(w * 0.75) - 20, x + w, y + int(w * 0.75)], fill=pal["border"])
    # favorite 44 target
    d.ellipse([x + w - 50, y + 6, x + w - 6, y + 50], fill=pal["black"])
    d.ellipse([x + w - 36, y + 20, x + w - 20, y + 36], outline=pal["white"], width=3)
    if featured:
        rr(d, [x + 8, y + 8, x + 64, y + 32], 12, fill=pal["black"])
        d.text((x + 36, y + 12), "مميز", font=body(11, True), fill=pal["white"], anchor="ma")
    ty = y + int(w * 0.75) + 8
    text_r(d, x + w - 12, ty, price, head(17), pal["text"])
    text_r(d, x + w - 12, ty + 28, title, body(13, True), pal["text"])
    text_r(d, x + w - 12, ty + 52, place, body(11), pal["muted"])
    return h


def search_sheet(pal, path, rtl=True):
    W, H = 360, 740
    img = Image.new("RGB", (W, H), pal["bg"])
    d = ImageDraw.Draw(img)
    # sticky search pill 52 + filter button
    rr(d, [14, 14, 288, 66], 26, fill=pal["surface"], outline=pal["muted"], width=2)
    text_r(d, 272, 30, "ابحث عن أي شيء...", body(14), pal["muted"])
    rr(d, [296, 14, 346, 66], 25, fill=pal["primary"])
    for i in range(3):
        d.line([309, 32 + i * 8, 333, 32 + i * 8], fill=pal["on_primary"], width=3)
    # active chips 44
    x = 346
    for label in ["سيارات ×", "الرياض ×", "مسح الكل"]:
        w = 92 if "سيارات" in label else 84
        x -= w
        rr(d, [x, 78, x + w, 122], 22, fill=pal["surface"], outline=pal["border"])
        d.text((x + w // 2, 90), label, font=body(12, True), fill=pal["text"], anchor="ma")
        x -= 8
    # count + grid/list toggle
    text_r(d, 346, 136, "128 نتيجة", head(17), pal["text"])
    rr(d, [14, 130, 58, 174], 22, fill=pal["surface"], outline=pal["border"])
    rr(d, [64, 130, 108, 174], 22, fill=pal["primary"])
    for gx in (76, 88):
        for gy in (142, 154):
            d.rectangle([gx, gy, gx + 8, gy + 8], fill=pal["on_primary"])
    for i in range(3):
        d.line([26, 144 + i * 7, 46, 144 + i * 7], fill=pal["muted"], width=3)
    cw = (W - 28 - 12) // 2
    card(d, 14, 188, cw, pal, "45,000 ر.س", "كامري 2022 فل كامل", "الرياض · قبل ساعة", featured=True)
    card(d, 14 + cw + 12, 188, cw, pal, "3,200 ر.س", "آيفون 15 برو ماكس", "جدة · قبل ساعتين")
    card(d, 14, 432, cw, pal, "850 ر.س", "كنب مجلس نظيف", "الدمام · اليوم")
    card(d, 14 + cw + 12, 432, cw, pal, "12,500 ر.س", "هيونداي توسان 2021", "مكة · أمس")
    img.save(path)


def filters_sheet(pal, path):
    W, H = 360, 740
    img = Image.new("RGB", (W, H), pal["bg"])
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, 120], fill=pal["black"])
    rr(d, [0, 110, W, H], 28, fill=pal["surface"])
    rr(d, [158, 122, 202, 127], 3, fill=pal["muted"])
    text_r(d, 346, 140, "الفلاتر", head(19), pal["text"])
    y = 186
    for label, chips in [("الترتيب", ["الأحدث", "الأرخص", "الأعلى سعرًا"]),
                         ("نوع البائع", ["الكل", "فرد", "تاجر"])]:
        text_r(d, 346, y, label, body(13, True), pal["text"])
        y += 30
        x = 346
        for i, c in enumerate(chips):
            w = 104
            x -= w
            fill = pal["primary"] if i == 0 else pal["surface"]
            rr(d, [x, y, x + w, y + 44], 22, fill=fill, outline=pal["border"])
            d.text((x + w // 2, y + 12), c, font=body(13, True),
                   fill=pal["on_primary"] if i == 0 else pal["text"], anchor="ma")
            x -= 8
        y += 66
    text_r(d, 346, y, "نطاق السعر", body(13, True), pal["text"])
    y += 30
    rr(d, [186, y, 346, y + 52], 26, fill=pal["surface"], outline=pal["muted"], width=2)
    rr(d, [14, y, 174, y + 52], 26, fill=pal["surface"], outline=pal["muted"], width=2)
    text_r(d, 330, y + 15, "من", body(14), pal["muted"])
    text_r(d, 158, y + 15, "إلى", body(14), pal["muted"])
    # footer clear + apply
    rr(d, [238, H - 76, 346, H - 28], 24, fill=pal["surface"], outline=pal["muted"], width=2)
    d.text((292, H - 62), "مسح الكل", font=body(13, True), fill=pal["text"], anchor="ma")
    rr(d, [14, H - 76, 226, H - 28], 24, fill=pal["primary"])
    d.text((120, H - 62), "تطبيق الفلاتر", font=body(14, True), fill=pal["on_primary"], anchor="ma")
    img.save(path)


def detail_sheet(pal, path):
    W, H = 360, 800
    img = Image.new("RGB", (W, H), pal["bg"])
    d = ImageDraw.Draw(img)
    # full-bleed gallery 4:3 + counter + dots
    d.rectangle([0, 0, W, 270], fill=pal["border"])
    rr(d, [292, 228, 348, 256], 14, fill=pal["black"])
    d.text((320, 234), "1 / 6", font=body(11, True), fill=pal["white"], anchor="ma")
    for i in range(6):
        cx = 180 + (i - 2.5) * 14
        d.ellipse([cx - 3, 240, cx + 3, 246], fill=pal["primary"] if i == 0 else pal["white"])
    d.ellipse([304, 12, 348, 56], fill=pal["black"])
    d.text((326, 22), "›", font=head(20), fill=pal["white"], anchor="ma")
    y = 286
    text_r(d, 346, y, "45,000 ر.س", head(24), pal["text"]); y += 40
    text_r(d, 346, y, "تويوتا كامري 2022 فل كامل", head(24), pal["text"]); y += 40
    text_r(d, 346, y, "الرياض · حي النرجس · قبل ساعة", body(13), pal["muted"]); y += 36
    # specs card
    rr(d, [14, y, 346, y + 104], 20, fill=pal["surface"], outline=pal["border"])
    text_r(d, 332, y + 12, "المواصفات", head(17), pal["text"])
    text_r(d, 332, y + 48, "الممشى: 62,000 كم", body(13), pal["text"])
    text_r(d, 332, y + 74, "القير: أوتوماتيك", body(13), pal["text"])
    y += 120
    # seller card + verification
    rr(d, [14, y, 346, y + 84], 20, fill=pal["surface"], outline=pal["border"])
    d.ellipse([278, y + 16, 330, y + 68], fill=pal["primary"])
    text_r(d, 266, y + 16, "أبو فهد", body(15, True), pal["text"])
    text_r(d, 266, y + 44, "بائع موثوق · الرياض", body(12), pal["success"])
    y += 100
    # safety
    rr(d, [14, y, 346, y + 64], 20, fill=pal["surface"], outline=pal["border"])
    text_r(d, 332, y + 12, "قابل البائع وافحص السلعة قبل الدفع", body(13, True), pal["text"])
    text_r(d, 332, y + 36, "لا تدفع عربونًا ولا تفتح روابط دفع", body(12), pal["muted"])
    # sticky chat/call bar (replaces bottom bar) + safe area
    d.rectangle([0, H - 84, W, H], fill=pal["surface"])
    d.line([0, H - 84, W, H - 84], fill=pal["border"], width=1)
    rr(d, [14, H - 72, 66, H - 20], 26, fill=pal["surface"], outline=pal["border"])
    d.ellipse([30, H - 56, 50, H - 36], outline=pal["notify"], width=3)
    rr(d, [74, H - 72, 126, H - 20], 26, fill=pal["success"])
    d.ellipse([88, H - 60, 112, H - 36], outline=pal["white"], width=3)
    rr(d, [134, H - 72, 346, H - 20], 26, fill=pal["primary"])
    d.text((240, H - 58), "تواصل مع البائع", font=body(15, True), fill=pal["on_primary"], anchor="ma")
    img.save(path)


def before_sheet(path):
    """Pre-batch-3: inline filters, spinner, amber featured, title
    before price, WhatsApp brand green, emerald gradient deals."""
    W, H = 360, 740
    img = Image.new("RGB", (W, H), "#FFFFFF")
    d = ImageDraw.Draw(img)
    for i in range(90):  # emerald gradient hero (removed in batch 3)
        d.line([0, i, W, i], fill=(5 + i // 3, 150 - i // 2, 105))
    d.text((180, 28), "صفقات اليوم", font=head(20), fill="#FFFFFF", anchor="ma")
    rr(d, [14, 110, 346, 154], 12, fill="#F1F5F9")
    text_r(d, 330, 122, "ابحث...", body(14), "#64748B")
    rr(d, [14, 166, 346, 286], 12, fill="#FFFFFF", outline="#E2E8F0")
    text_r(d, 330, 178, "فلاتر مدمجة في الصفحة", body(13, True), "#0F172A")
    for i, c in enumerate(["الأحدث", "الأرخص"]):
        rr(d, [250 - i * 110, 210, 340 - i * 110, 240], 15, fill="#0F766E" if i == 0 else "#F1F5F9")
        d.text((295 - i * 110, 217), c, font=body(12, True), fill="#FFFFFF" if i == 0 else "#0F172A", anchor="ma")
    d.arc([150, 320, 210, 380], 20, 300, fill="#0F766E", width=5)  # spinner
    d.text((180, 392), "جاري التحميل...", font=body(13), fill="#64748B", anchor="ma")
    rr(d, [14, 440, 346, 640], 12, fill="#FFFFFF", outline="#E2E8F0")
    text_r(d, 330, 456, "تويوتا كامري 2022", body(15, True), "#0F172A")
    text_r(d, 330, 486, "الرياض", body(12), "#64748B")
    text_r(d, 330, 514, "45,000 ر.س", body(15, True), "#0F766E")
    rr(d, [258, 552, 330, 576], 12, fill="#FEF3C7")
    d.text((294, 556), "مميز", font=body(11, True), fill="#B45309", anchor="ma")
    rr(d, [14, 660, 170, 708], 12, fill="#25D366")
    d.text((92, 674), "واتساب", font=body(14, True), fill="#FFFFFF", anchor="ma")
    rr(d, [182, 660, 346, 708], 12, fill="#0B5FFF")
    d.text((264, 674), "محادثة", font=body(14, True), fill="#FFFFFF", anchor="ma")
    img.save(path)


def main():
    (OUT / "before").mkdir(parents=True, exist_ok=True)
    (OUT / "after").mkdir(parents=True, exist_ok=True)
    before_sheet(OUT / "before" / "search-detail-360-light-rtl.png")
    search_sheet(LIGHT, OUT / "after" / "search-360-light-rtl.png")
    search_sheet(DARK, OUT / "after" / "search-360-dark-rtl.png")
    filters_sheet(LIGHT, OUT / "after" / "filters-bottomsheet-360-light-rtl.png")
    detail_sheet(LIGHT, OUT / "after" / "listing-detail-360-light-rtl.png")
    detail_sheet(DARK, OUT / "after" / "listing-detail-360-dark-rtl.png")
    print("specimens written")


if __name__ == "__main__":
    main()
