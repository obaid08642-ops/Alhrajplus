// Internal component preview (batch 1 identity). Route is registered
// only when REACT_APP_DESIGN_PREVIEW=1 at build time and is noindex;
// used for before/after screenshots and owner review. Sample content
// is illustrative only, never presented as real listings.
import React, { useState } from "react";
import {
    Button, Input, Select, Chip, Tabs, Header, NotifyBadge,
    BottomSheet, Dialog, ToastViewport, useToasts, Skeleton,
    EmptyState, ErrorState, ListingCard, CategoryIcon,
    CATEGORY_ICON_KEYS, Icon,
} from "@/components/ui";

const section = {
    background: "var(--surface)", border: "1px solid var(--border)",
    borderRadius: "var(--radius-card)", padding: 18, marginBottom: 16,
};
const h2 = {
    fontFamily: "var(--font-heading)", fontWeight: 700,
    fontSize: "var(--font-size-h2)", color: "var(--text)", margin: "0 0 14px",
};
const row = { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" };

export default function DesignPreviewPage() {
    const [tab, setTab] = useState("all");
    const [chip, setChip] = useState("cars");
    const [sheet, setSheet] = useState(false);
    const [dialog, setDialog] = useState(false);
    const { toasts, push, dismiss } = useToasts();
    return (
        <div style={{ background: "var(--bg)", minHeight: "100dvh",
                      paddingBottom: "calc(24px + var(--safe-bottom))" }}>
            <Header actions={(
                <>
                    <span style={{ position: "relative", display: "inline-flex" }}>
                        <Icon name="bell" size={24} color="text" />
                        <NotifyBadge count={3} style={{
                            position: "absolute", top: -6, insetInlineEnd: -8,
                        }} />
                    </span>
                    <Button variant="lime" icon="plus">أضف إعلان</Button>
                </>
            )} />
            <main style={{ padding: "8px var(--page-margin)", maxWidth: 1100, margin: "0 auto" }}>
                <h1 style={{
                    fontFamily: "var(--font-heading)", fontWeight: 700,
                    fontSize: "var(--font-size-h1)", color: "var(--text)",
                }}>معاينة مكونات شاري — دفعة 1</h1>

                <section style={section}>
                    <h2 style={h2}>الأزرار</h2>
                    <div style={row}>
                        <Button>أساسي</Button>
                        <Button variant="secondary">ثانوي</Button>
                        <Button variant="lime" icon="plus">أضف إعلان</Button>
                        <Button variant="danger">حذف</Button>
                        <Button variant="ghost">رابط</Button>
                        <Button loading>تحميل</Button>
                        <Button disabled>معطّل</Button>
                    </div>
                </section>

                <section style={section}>
                    <h2 style={h2}>الحقول</h2>
                    <div style={{ display: "grid", gap: 14,
                                  gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))" }}>
                        <Input label="عنوان الإعلان" placeholder="مثال: آيفون 15 برو" />
                        <Input label="السعر" placeholder="0" error="أدخل سعرًا صحيحًا" showError />
                        <Select label="المدينة" options={[
                            { value: "riyadh", label: "الرياض" },
                            { value: "jeddah", label: "جدة" },
                        ]} />
                    </div>
                </section>

                <section style={section}>
                    <h2 style={h2}>التبويبات والشرائح</h2>
                    <Tabs ariaLabel="preview tabs" value={tab} onChange={setTab}
                          tabs={[
                              { value: "all", label: "الكل", icon: "grid" },
                              { value: "fav", label: "المفضلة", icon: "heart", count: 5 },
                              { value: "chat", label: "رسائلي", icon: "chat", count: 12 },
                          ]} />
                    <div style={{ ...row, marginTop: 14 }}>
                        {[["cars", "سيارات"], ["homes", "عقارات"], ["phones", "جوالات"]].map(([v, l]) => (
                            <Chip key={v} selected={chip === v}
                                  onClick={() => setChip(v)}>{l}</Chip>
                        ))}
                    </div>
                </section>

                <section style={section}>
                    <h2 style={h2}>أيقونات الفئات (عينة قابلة للاستبدال — بانتظار اعتماد المالك)</h2>
                    <div style={row}>
                        {CATEGORY_ICON_KEYS.map((k) => (
                            <span key={k} style={{ textAlign: "center" }}>
                                <CategoryIcon category={k} size={64} label={k} />
                                <span style={{
                                    display: "block", marginTop: 4,
                                    fontSize: "var(--font-size-label)",
                                    color: "var(--text-muted)",
                                    fontFamily: "var(--font-body)",
                                }}>{k}</span>
                            </span>
                        ))}
                    </div>
                </section>

                <section style={section}>
                    <h2 style={h2}>بطاقة إعلان</h2>
                    <div style={{
                        display: "grid", gap: 14,
                        gridTemplateColumns: "repeat(auto-fill,minmax(240px,1fr))",
                    }}>
                        <ListingCard title="آيفون 15 برو ماكس 256GB — حالة ممتازة مع العلبة"
                                     priceLabel="3,850 ر.س" city="الرياض"
                                     timeLabel="قبل ساعة" featured
                                     featuredLabel="مميز"
                                     onToggleFavorite={async () => {}} />
                        <ListingCard title="شقة ثلاث غرف قريبة من الجامعة"
                                     priceLabel="28,000 ر.س / سنة" city="جدة"
                                     timeLabel="قبل يوم"
                                     onToggleFavorite={async () => {
                                         throw new Error("preview rollback");
                                     }}
                                     onFavoriteError={() => push({
                                         message: "تعذّر الحفظ — تم التراجع",
                                         tone: "danger",
                                     })} />
                        <Skeleton variant="card" />
                    </div>
                </section>

                <section style={section}>
                    <h2 style={h2}>فقاعات المحادثة</h2>
                    <div style={{ display: "grid", gap: 8, maxWidth: 420 }}>
                        <div style={{
                            justifySelf: "end", background: "var(--bubble-own)",
                            color: "var(--on-bubble-own)", borderRadius: 20,
                            padding: "10px 14px", fontFamily: "var(--font-body)",
                            fontSize: "var(--font-size-body)",
                        }}>هل ما زال الإعلان متاحًا؟</div>
                        <div style={{
                            justifySelf: "start", background: "var(--bubble-other)",
                            color: "var(--on-bubble-other)",
                            border: "1px solid var(--border)", borderRadius: 20,
                            padding: "10px 14px", fontFamily: "var(--font-body)",
                            fontSize: "var(--font-size-body)",
                        }}>نعم، متاح. تفضّل بالتواصل.</div>
                    </div>
                </section>

                <section style={section}>
                    <h2 style={h2}>الأسطح والحالات</h2>
                    <div style={row}>
                        <Button variant="secondary" onClick={() => setSheet(true)}>فتح BottomSheet</Button>
                        <Button variant="secondary" onClick={() => setDialog(true)}>فتح Dialog</Button>
                        <Button variant="secondary" onClick={() => push({
                            message: "تم حفظ الإعلان", tone: "success",
                            actionLabel: "تراجع",
                        })}>إظهار Toast</Button>
                    </div>
                    <div style={{
                        display: "grid", gap: 14, marginTop: 16,
                        gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))",
                    }}>
                        <EmptyState title="لا توجد نتائج"
                                    message="كن أول من يعلن في مدينتك"
                                    actionLabel="أضف إعلانك" onAction={() => {}} />
                        <ErrorState title="حدث خطأ"
                                    message="تعذّر تحميل المحتوى"
                                    retryLabel="إعادة المحاولة" onRetry={() => {}} />
                        <Skeleton variant="list" lines={3} />
                    </div>
                </section>
            </main>

            <BottomSheet open={sheet} onClose={() => setSheet(false)} title="الفلاتر">
                <div style={{ display: "grid", gap: 14 }}>
                    <Select label="الترتيب" options={[
                        { value: "new", label: "الأحدث" },
                        { value: "price", label: "السعر: من الأقل" },
                    ]} />
                    <div style={row}>
                        <Chip selected>جديد</Chip><Chip>مستعمل</Chip>
                    </div>
                    <Button onClick={() => setSheet(false)}>عرض النتائج</Button>
                </div>
            </BottomSheet>
            <Dialog open={dialog} onClose={() => setDialog(false)} title="تأكيد الحذف"
                    actions={(
                        <>
                            <Button variant="secondary" onClick={() => setDialog(false)}>إلغاء</Button>
                            <Button variant="danger" onClick={() => setDialog(false)}>حذف</Button>
                        </>
                    )}>
                هل أنت متأكد من حذف هذا الإعلان؟ لا يمكن التراجع.
            </Dialog>
            <ToastViewport toasts={toasts} onDismiss={dismiss} />
        </div>
    );
}
