#!/usr/bin/env python3
"""Batch 4 specimen sheets: posting / auth / account / chat / notifications.

Rendered locally from the exact identity token + geometry values in
code (batch 1 tokens, batch 4 surfaces). These are specimen sheets,
NOT browser or device captures — see README.md for the blocker.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[4]
OUT = Path(__file__).resolve().parent
FONTS = ROOT / "mobile" / "assets" / "fonts"

LIGHT = dict(bg="#F5F5F7", surface="#FFFFFF", text="#161616", muted="#5F5F66",
             border="#E5E5EA", strong="#C9C9D1", primary="#FF6A00",
             on_primary="#161616", primary_text="#B34700", tint_bg="#FFF1E6",
             tint="#FFB88A", bubble_own="#FFB88A", on_bubble_own="#161616",
             bubble_other="#FFFFFF", notify="#F4544A", on_notify="#161616",
             black="#161616", white="#FFFFFF", danger="#C62828")
DARK = dict(bg="#0F0F10", surface="#1C1C1E", text="#F5F5F7", muted="#A1A1A8",
            border="#2C2C2E", strong="#3A3A3C", primary="#FF7A1A",
            on_primary="#161616", primary_text="#FF7A1A", tint_bg="#2A1A0E",
            tint="#7A3D12", bubble_own="#7A3D12", on_bubble_own="#F5F5F7",
            bubble_other="#1C1C1E", notify="#F4544A", on_notify="#161616",
            black="#161616", white="#FFFFFF", danger="#FF6B6B")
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


def progress(d, pal, current=2):
    labels = ["الفئة", "الصور", "التفاصيل", "السعر", "المكان", "المراجعة"]
    seg_w = (W - 28 - 5 * 6) // 6
    x = W - 14
    for i, label in enumerate(labels):
        x -= seg_w
        color = pal["primary"] if i < current else pal["tint"] if i == current else pal["border"]
        rr(d, [x, 64, x + seg_w, 68], 2, fill=color)
        tc(d, x + seg_w // 2, 74, label, body(11, i == current),
           pal["primary_text"] if i == current else pal["muted"])
        x -= 6


def post_sheet(pal, path):
    img, d = sheet(pal)
    tr(d, W - 14, 16, "إضافة إعلان", head(20), pal["text"])
    progress(d, pal)
    rr(d, [14, 112, W - 14, 196], 20, fill=pal["surface"], outline=pal["border"])
    tr(d, W - 28, 124, "الصور", body(14, True), pal["text"])
    for i in range(3):
        x = W - 28 - (i + 1) * 72 + 8
        rr(d, [x, 150, x + 64, 186], 12, fill=pal["tint_bg"], outline=pal["border"])
    rr(d, [14, 210, W - 14, 330], 20, fill=pal["surface"], outline=pal["border"])
    tr(d, W - 28, 222, "العنوان", body(13, True), pal["text"])
    rr(d, [28, 248, W - 28, 300], 26, fill=pal["surface"], outline=pal["danger"], width=2)
    tr(d, W - 44, 264, "كام", body(14), pal["text"])
    tr(d, W - 28, 306, "العنوان قصير جدًا", body(11), pal["danger"])
    rr(d, [14, 344, W - 14, 430], 20, fill=pal["surface"], outline=pal["border"])
    tr(d, W - 28, 356, "مسودة محفوظة", body(13, True), pal["primary_text"])
    tr(d, W - 28, 384, "تُحفظ تلقائيًا أثناء الكتابة", body(12), pal["muted"])
    # sticky bar: Next (secondary) + publish (primary, black text)
    d.rectangle([0, H - 88, W, H], fill=pal["surface"])
    d.line([0, H - 88, W, H - 88], fill=pal["border"])
    rr(d, [14, H - 76, 120, H - 24], 26, fill=pal["surface"], outline=pal["strong"], width=2)
    tc(d, 67, H - 60, "التالي", body(14, True), pal["text"])
    rr(d, [130, H - 76, W - 14, H - 24], 26, fill=pal["primary"])
    tc(d, (130 + W - 14) // 2, H - 60, "نشر الإعلان", body(15, True), pal["on_primary"])
    img.save(path)


def auth_sheet(pal, path):
    img, d = sheet(pal)
    rr(d, [14, 90, W - 14, 650], 20, fill=pal["surface"], outline=pal["border"])
    tc(d, W // 2, 120, "شاري", head(28), pal["text"])
    tc(d, W // 2, 162, "مرحباً بعودتك", body(15, True), pal["text"])
    for i, ph in enumerate(["البريد أو الجوال", "كلمة المرور"]):
        y = 210 + i * 66
        rr(d, [28, y, W - 28, y + 52], 26, fill=pal["surface"], outline=pal["strong"], width=2)
        tr(d, W - 44, y + 15, ph, body(14), pal["muted"])
    rr(d, [28, 350, W - 28, 402], 26, fill=pal["primary"])
    tc(d, W // 2, 366, "تسجيل الدخول", body(15, True), pal["on_primary"])
    tc(d, W // 2, 420, "أو تابع عبر", body(12), pal["muted"])
    rr(d, [28, 452, W - 28, 500], 24, fill=pal["black"])
    tc(d, W // 2, 466, "المتابعة عبر Apple", body(14, True), pal["white"])
    rr(d, [28, 512, W - 28, 560], 24, fill=pal["surface"], outline=pal["strong"], width=2)
    tc(d, W // 2, 526, "المتابعة عبر Google", body(14, True), pal["text"])
    img.save(path)


def chat_sheet(pal, path):
    img, d = sheet(pal)
    d.rectangle([0, 0, W, 64], fill=pal["primary"])
    tr(d, W - 14, 20, "أبو فهد", body(16, True), pal["on_primary"])
    # safety notice
    rr(d, [14, 78, W - 14, 126], 16, fill=pal["tint_bg"], outline=pal["border"])
    tr(d, W - 28, 88, "لا تحوّل مبلغًا قبل المعاينة", body(12, True), pal["primary_text"])
    tr(d, W - 28, 106, "قابل البائع في مكان آمن", body(11), pal["muted"])
    # other bubble (start side in RTL = right)
    rr(d, [W - 230, 150, W - 14, 210], 20, fill=pal["bubble_other"], outline=pal["border"])
    tr(d, W - 28, 164, "هل السعر قابل للتفاوض؟", body(14), pal["text"])
    tr(d, W - 28, 188, "10:24", body(11), pal["muted"])
    # own bubble primary-tint
    rr(d, [14, 230, 230, 290], 20, fill=pal["bubble_own"])
    d.text((28, 244), "نعم، بحدود بسيطة", font=body(14), fill=pal["on_bubble_own"])
    d.text((28, 268), "10:25 ✓✓", font=body(11), fill=pal["on_bubble_own"])
    # list row with notify badge
    rr(d, [14, 330, W - 14, 410], 20, fill=pal["surface"], outline=pal["border"])
    d.ellipse([W - 78, 346, W - 30, 394], fill=pal["primary"])
    tr(d, W - 92, 348, "سارة", body(14, True), pal["text"])
    tr(d, W - 92, 374, "تمام، أشوفك بكرة", body(12), pal["muted"])
    d.ellipse([28, 356, 56, 384], fill=pal["notify"])
    tc(d, 42, 362, "3", body(12, True), pal["on_notify"])
    # skeleton rows
    for i in range(3):
        y = 434 + i * 64
        rr(d, [14, y, W - 14, y + 52], 16, fill=pal["border"])
    # composer
    d.rectangle([0, H - 84, W, H], fill=pal["surface"])
    rr(d, [76, H - 72, W - 14, H - 20], 26, fill=pal["surface"], outline=pal["strong"], width=2)
    tr(d, W - 30, H - 56, "رسالة...", body(14), pal["muted"])
    d.ellipse([14, H - 72, 66, H - 20], fill=pal["primary"])
    tc(d, 40, H - 58, "↑", body(18, True), pal["on_primary"])
    img.save(path)


def account_sheet(pal, path):
    img, d = sheet(pal)
    d.rectangle([0, 0, W, 150], fill=pal["black"])
    d.ellipse([W - 84, 30, W - 28, 86], fill=pal["primary"])
    tc(d, W - 56, 44, "أ", head(22), pal["on_primary"])
    tr(d, W - 98, 36, "أحمد", body(17, True), pal["white"])
    tr(d, W - 98, 64, "حساب موثّق", body(12), pal["white"])
    rows = ["إعلاناتي", "المفضلة", "عملاتي المكتسبة", "إعدادات الحساب", "الإشعارات"]
    rr(d, [14, 170, W - 14, 170 + len(rows) * 52], 20, fill=pal["surface"], outline=pal["border"])
    for i, label in enumerate(rows):
        y = 170 + i * 52
        if i:
            d.line([28, y, W - 28, y], fill=pal["border"])
        rr(d, [W - 58, y + 10, W - 26, y + 42], 10, fill=pal["tint_bg"])
        tr(d, W - 70, y + 16, label, body(14), pal["text"])
        d.text((30, y + 16), "‹", font=body(16, True), fill=pal["muted"])
        if label == "الإشعارات":
            d.ellipse([52, y + 16, 76, y + 40], fill=pal["notify"])
            tc(d, 64, y + 20, "2", body(11, True), pal["on_notify"])
    # notifications unread row + empty/error labels
    y = 170 + len(rows) * 52 + 20
    rr(d, [14, y, W - 14, y + 76], 20, fill=pal["tint_bg"], outline=pal["border"])
    d.ellipse([W - 40, y + 16, W - 26, y + 30], fill=pal["notify"])
    tr(d, W - 52, y + 14, "رد جديد على إعلانك", body(13, True), pal["text"])
    tr(d, W - 52, y + 40, "قبل ٥ دقائق", body(11), pal["muted"])
    img.save(path)


def before_sheet(path):
    pal = LIGHT
    img, d = sheet(pal)
    tr(d, W - 14, 16, "إضافة إعلان", head(20), pal["text"])
    # two dots only
    for i in range(2):
        cx = W // 2 - 14 + i * 28
        d.ellipse([cx - 6, 60, cx + 6, 72], fill="#0EA5A4" if i == 0 else pal["border"])
    rr(d, [14, 96, W - 14, 240], 24, fill="#ECFDF5", outline="#A7F3D0")
    tr(d, W - 28, 112, "تفاصيل الإعلان", body(14, True), "#065F46")
    rr(d, [28, 146, W - 28, 198], 12, fill=pal["white"], outline="#A7F3D0")
    tr(d, W - 44, 162, "العنوان", body(14), pal["muted"])
    # sky bubble + white-on-orange counter
    rr(d, [14, 270, 240, 330], 18, fill="#0EA5E9")
    d.text((28, 286), "رسالتي", font=body(14), fill=pal["white"])
    d.ellipse([W - 70, 270, W - 30, 310], fill="#F97316")
    tc(d, W - 50, 280, "3", body(14, True), pal["white"])
    tc(d, W // 2, 380, "جاري التحميل...", body(14), pal["muted"])
    d.arc([W // 2 - 22, 420, W // 2 + 22, 464], 30, 300, fill="#0EA5A4", width=5)
    # green publish, white text
    rr(d, [14, H - 76, W - 14, H - 24], 16, fill="#059669")
    tc(d, W // 2, H - 60, "نشر الإعلان", body(15, True), pal["white"])
    img.save(path)


def main():
    (OUT / "before").mkdir(exist_ok=True)
    (OUT / "after").mkdir(exist_ok=True)
    before_sheet(OUT / "before" / "post-chat-360-light-rtl.png")
    post_sheet(LIGHT, OUT / "after" / "post-360-light-rtl.png")
    post_sheet(DARK, OUT / "after" / "post-360-dark-rtl.png")
    auth_sheet(LIGHT, OUT / "after" / "auth-360-light-rtl.png")
    chat_sheet(LIGHT, OUT / "after" / "chat-360-light-rtl.png")
    chat_sheet(DARK, OUT / "after" / "chat-360-dark-rtl.png")
    account_sheet(LIGHT, OUT / "after" / "account-360-light-rtl.png")
    account_sheet(DARK, OUT / "after" / "account-360-dark-rtl.png")
    print("wrote 8 specimen sheets")


if __name__ == "__main__":
    main()
