#!/usr/bin/env python3
"""Batch 5 specimen sheets: rest of screens + admin (final identity batch).

Rendered locally from the exact identity token + geometry values in
code. Specimen sheets, NOT browser or device captures — see README.md.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[4]
OUT = Path(__file__).resolve().parent
FONTS = ROOT / "mobile" / "assets" / "fonts"

LIGHT = dict(bg="#F5F5F7", surface="#FFFFFF", text="#161616", muted="#5F5F66",
             border="#E5E5EA", primary="#FF6A00", on_primary="#161616",
             primary_text="#B34700", tint_bg="#FFF1E6", lime="#C6F432",
             on_lime="#161616", notify="#F4544A", black="#161616",
             white="#FFFFFF", danger="#C62828", danger_bg="#FDECEA",
             success="#1B7F4B", success_bg="#EAF6EF", warning="#B45309",
             warning_bg="#FFF4D6", skeleton="#E9E9EE")
DARK = dict(bg="#0F0F10", surface="#1C1C1E", text="#F5F5F7", muted="#A1A1A8",
            border="#2C2C2E", primary="#FF7A1A", on_primary="#161616",
            primary_text="#FF7A1A", tint_bg="#2A1A0E", lime="#C6F432",
            on_lime="#161616", notify="#F4544A", black="#161616",
            white="#FFFFFF", danger="#FF6B6B", danger_bg="#3A1714",
            success="#4CC38A", success_bg="#12301F", warning="#F5B544",
            warning_bg="#33270A", skeleton="#242426")
W, H = 360, 740


def body(size, bold=False):
    name = "IBMPlexSansArabic_700Bold.ttf" if bold else "IBMPlexSansArabic_400Regular.ttf"
    return ImageFont.truetype(str(FONTS / name), size)


def head(size):
    return ImageFont.truetype(str(FONTS / "ReadexPro_700Bold.ttf"), size)


def rr(d, box, radius, **kw):
    d.rounded_rectangle(box, radius=radius, **kw)


def tr(d, x, y, s, f, fill):
    d.text((x, y), s, font=f, fill=fill, anchor="ra")


def tc(d, x, y, s, f, fill):
    d.text((x, y), s, font=f, fill=fill, anchor="ma")


def sheet(pal):
    img = Image.new("RGB", (W, H), pal["bg"])
    return img, ImageDraw.Draw(img)


def card(d, pal, y, h=92):
    rr(d, (14, y, W - 14, y + h), 20, fill=pal["surface"], outline=pal["border"])


def chip(d, pal, x, y, label, fill, fg):
    w = 26 + len(label) * 8
    rr(d, (x - w, y, x, y + 32), 16, fill=fill)
    tc(d, x - w // 2, y + 6, label, body(12, True), fg)
    return x - w - 8


def auctions(pal, name):
    img, d = sheet(pal)
    tr(d, W - 14, 18, "المزادات الحية", head(24), pal["text"])
    rr(d, (14, 58, W - 14, 168), 24, fill=pal["tint_bg"], outline=pal["border"])
    rr(d, (W - 82, 76, W - 30, 128), 16, fill=pal["lime"])
    tr(d, W - 96, 78, "مزاد مباشر الآن", head(19), pal["text"])
    tr(d, W - 96, 108, "ينتهي خلال ٠٢:١٤:٠٩", body(13), pal["muted"])
    x = W - 30
    x = chip(d, pal, x, 196, "الكل", pal["primary"], pal["on_primary"])
    x = chip(d, pal, x, 196, "سيارات", pal["surface"], pal["text"])
    chip(d, pal, x, 196, "عقارات", pal["surface"], pal["text"])
    for i, (title, price) in enumerate([("تويوتا كامري ٢٠٢٢", "٨٥٬٠٠٠ ر.س"),
                                        ("شقة حي النرجس", "٤٥٠٬٠٠٠ ر.س")]):
        y = 244 + i * 150
        card(d, pal, y, 136)
        rr(d, (W - 118, y + 14, W - 28, y + 104), 16, fill=pal["skeleton"])
        tr(d, W - 130, y + 16, title, body(15, True), pal["text"])
        tr(d, W - 130, y + 44, "أعلى مزايدة", body(12), pal["muted"])
        tr(d, W - 130, y + 64, price, head(19), pal["primary_text"])
        rr(d, (28, y + 88, 150, y + 132), 22, fill=pal["primary"])
        tc(d, 89, y + 100, "زايد الآن", body(14, True), pal["on_primary"])
    # skeleton row (loading state)
    y = 552
    card(d, pal, y, 92)
    rr(d, (W - 104, y + 14, W - 28, y + 78), 14, fill=pal["skeleton"])
    rr(d, (150, y + 18, W - 118, y + 34), 8, fill=pal["skeleton"])
    rr(d, (190, y + 44, W - 118, y + 58), 7, fill=pal["skeleton"])
    img.save(OUT / "after" / name)


def stories(name):
    img = Image.new("RGB", (W, H), "#161616")
    d = ImageDraw.Draw(img)
    # progress segments under safe-area
    for i in range(4):
        x0 = 14 + i * 85
        rr(d, (x0, 44, x0 + 76, 48), 2, fill="#FFFFFF" if i == 0 else "#5F5F66")
    d.ellipse((W - 58, 62, W - 14, 106), fill="#FF6A00")
    tr(d, W - 68, 70, "متجر الشمال", body(14, True), "#FFFFFF")
    tr(d, W - 68, 92, "قبل ساعتين", body(12), "#A1A1A8")
    rr(d, (14, 560, W - 14, 668), 20, fill="#161616", outline="#2C2C2E")
    tr(d, W - 28, 574, "عرض اليوم على السيارات", head(19), "#FFFFFF")
    tr(d, W - 28, 604, "الرياض · ١٢٠٠ مشاهدة", body(13), "#A1A1A8")
    rr(d, (28, 628, 150, 664), 18, fill="#FF6A00")
    tc(d, 89, 637, "عرض الإعلان", body(13, True), "#161616")
    img.save(OUT / "after" / name)


def coins_seller(pal, name):
    img, d = sheet(pal)
    tr(d, W - 14, 18, "عملاتي المكتسبة", head(24), pal["text"])
    rr(d, (14, 58, W - 14, 176), 24, fill=pal["black"])
    tr(d, W - 30, 74, "الرصيد المكتسب", body(13), pal["white"])
    tr(d, W - 30, 98, "١٢٠ عملة", head(24), pal["lime"])
    tr(d, W - 30, 136, "من دعوة الأصدقاء فقط — بلا شراء", body(12), pal["white"])
    rows = [("ترقية إعلان", "١٠ عملات", pal["tint_bg"], pal["primary_text"]),
            ("تمييز إعلان", "١٥ عملة", pal["success_bg"], pal["success"]),
            ("باقة التمييز", "٣٠ عملة", pal["warning_bg"], pal["warning"])]
    for i, (label, val, bgc, fg) in enumerate(rows):
        y = 196 + i * 76
        card(d, pal, y, 64)
        tr(d, W - 30, y + 20, label, body(15, True), pal["text"])
        chip(d, pal, 120, y + 16, val, bgc, fg)
    tr(d, W - 14, 440, "لوحة البائع", head(19), pal["text"])
    for i, (label, val) in enumerate([("إعلانات نشطة", "٢٤"), ("عروض جديدة", "٧")]):
        x0 = 14 + i * 170
        rr(d, (x0, 478, x0 + 162, 570), 20, fill=pal["surface"], outline=pal["border"])
        tc(d, x0 + 81, 492, val, head(24), pal["primary_text"])
        tc(d, x0 + 81, 530, label, body(13), pal["muted"])
    rr(d, (14, 592, W - 14, 660), 20, fill=pal["danger_bg"])
    tr(d, W - 30, 608, "تعذر التحميل — حاول مجددًا", body(14, True), pal["danger"])
    rr(d, (28, 608, 118, 648), 20, fill=pal["danger"])
    tc(d, 73, 618, "إعادة", body(13, True), pal["white"] if pal is LIGHT else pal["black"])
    img.save(OUT / "after" / name)


def admin(name):
    pal = LIGHT
    img, d = sheet(pal)
    rr(d, (W - 150, 0, W, H), 0, fill=pal["black"])
    tr(d, W - 18, 20, "إدارة شاري", head(19), pal["white"])
    items = ["نظرة عامة", "المستخدمون", "الإعلانات", "البلاغات", "المراقبة"]
    for i, label in enumerate(items):
        y = 70 + i * 56
        if i == 1:
            rr(d, (W - 138, y, W - 12, y + 44), 12, fill=pal["lime"])
            tr(d, W - 24, y + 11, label, body(14, True), pal["black"])
        else:
            tr(d, W - 24, y + 11, label, body(14, True), pal["white"])
    tr(d, 196, 20, "المستخدمون", head(24), pal["text"])
    x = 196
    x = chip(d, pal, x, 64, "الكل", pal["primary"], pal["on_primary"])
    chip(d, pal, x, 64, "موثّق", pal["surface"], pal["text"])
    for i in range(4):
        y = 116 + i * 96
        rr(d, (14, y, 196, y + 84), 16, fill=pal["surface"], outline=pal["border"])
        rr(d, (150, y + 14, 182, y + 46), 10, fill=pal["tint_bg"])
        rr(d, (70, y + 18, 140, y + 32), 7, fill=pal["skeleton"])
        rr(d, (96, y + 42, 140, y + 54), 6, fill=pal["skeleton"])
    img.save(OUT / "after" / name)


def before(name):
    img = Image.new("RGB", (W, H), "#F1F6FA")
    d = ImageDraw.Draw(img)
    # legacy navy/sky/gold gradient approximated by bands
    for i, c in enumerate(["#0A1128", "#151E32", "#2196D9", "#89CFF0"]):
        d.rectangle((0, i * 42, W, (i + 1) * 42), fill=c)
    tr(d, W - 14, 60, "المزادات", head(24), "#FFFFFF")
    rr(d, (14, 196, W - 14, 330), 16, fill="#FFFFFF", outline="#CBD5E1")
    tr(d, W - 30, 212, "مزاد مباشر", body(15, True), "#0F172A")
    tr(d, W - 30, 244, "٨٥٬٠٠٠ ر.س", head(19), "#0F766E")
    rr(d, (28, 272, 150, 316), 8, fill="#059669")
    tc(d, 89, 284, "زايد الآن", body(14, True), "#FFFFFF")
    rr(d, (14, 354, W - 14, 470), 16, fill="#FEF3C7", outline="#F59E0B")
    tr(d, W - 30, 372, "عملات ومحفظة", body(15, True), "#92400E")
    tr(d, W - 30, 404, "اشحن رصيدك الآن", body(13), "#B45309")
    d.ellipse((28, 396, 92, 460), fill="#D4AF37")
    img.save(OUT / "before" / name)


if __name__ == "__main__":
    before("rest-360-light-rtl.png")
    auctions(LIGHT, "auctions-360-light-rtl.png")
    auctions(DARK, "auctions-360-dark-rtl.png")
    stories("stories-360-black-rtl.png")
    coins_seller(LIGHT, "coins-seller-360-light-rtl.png")
    coins_seller(DARK, "coins-seller-360-dark-rtl.png")
    admin("admin-360-light-rtl.png")
    print("batch-5 specimens written")
