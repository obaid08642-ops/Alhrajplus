// Internal component preview (batch 1, mobile). Not registered in
// navigation; mount manually in a dev build for owner review /
// device screenshots. Sample content is illustrative only.
import React, { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeMode } from "../../ThemeContext";
import { font, PAGE_MARGIN } from "../../theme";
import {
    Button, Input, Select, Chip, Tabs, Header, BottomSheet, Dialog,
    ToastViewport, useToasts, Skeleton, EmptyState, ErrorState,
    ListingCard, CategoryIcon,
} from "./index";

export default function DesignPreviewScreen() {
    const { palette } = useThemeMode();
    const insets = useSafeAreaInsets();
    const [tab, setTab] = useState("all");
    const [sheet, setSheet] = useState(false);
    const [dialog, setDialog] = useState(false);
    const { toasts, push, dismiss } = useToasts();
    const section = {
        backgroundColor: palette.surface, borderWidth: 1,
        borderColor: palette.border, borderRadius: 20,
        padding: 18, marginBottom: 16, gap: 12,
    };
    const h2 = {
        color: palette.text, fontFamily: font.headingFamily,
        fontWeight: "700", fontSize: 19,
    };
    return (
        <View style={{ flex: 1, backgroundColor: palette.bg }}>
            <Header actions={<Button variant="lime" icon="plus">أضف إعلان</Button>} />
            <ScrollView contentContainerStyle={{
                paddingHorizontal: PAGE_MARGIN,
                paddingBottom: 24 + insets.bottom,
            }}>
                <Text style={{
                    color: palette.text, fontFamily: font.headingFamily,
                    fontWeight: "700", fontSize: 24, marginVertical: 12,
                }}>معاينة مكونات شاري — دفعة 1</Text>
                <View style={section}>
                    <Text style={h2}>الأزرار</Text>
                    <Button>أساسي</Button>
                    <Button variant="secondary">ثانوي</Button>
                    <Button variant="lime" icon="plus">أضف إعلان</Button>
                    <Button variant="danger">حذف</Button>
                    <Button loading>تحميل</Button>
                </View>
                <View style={section}>
                    <Text style={h2}>الحقول</Text>
                    <Input label="عنوان الإعلان" placeholder="مثال: آيفون 15 برو" />
                    <Input label="السعر" placeholder="0" error="أدخل سعرًا صحيحًا" />
                    <Select label="المدينة" valueLabel="الرياض" onPress={() => setSheet(true)} />
                </View>
                <View style={section}>
                    <Text style={h2}>التبويبات والشرائح</Text>
                    <Tabs value={tab} onChange={setTab} tabs={[
                        { value: "all", label: "الكل", icon: "grid" },
                        { value: "fav", label: "المفضلة", icon: "heart", count: 5 },
                        { value: "chat", label: "رسائلي", icon: "chat", count: 12 },
                    ]} />
                    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                        <Chip selected>سيارات</Chip><Chip>عقارات</Chip><Chip>جوالات</Chip>
                    </View>
                </View>
                <View style={section}>
                    <Text style={h2}>أيقونات الفئات (عينة — بانتظار اعتماد المالك)</Text>
                    <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
                        {["car", "home", "phone", "sofa", "shirt", "briefcase",
                          "paw", "gamepad", "leaf", "gem", "tv", "all"].map((k) => (
                            <CategoryIcon key={k} category={k} size={64} label={k} />
                        ))}
                    </View>
                </View>
                <View style={section}>
                    <Text style={h2}>بطاقة إعلان</Text>
                    <ListingCard title="آيفون 15 برو ماكس 256GB — حالة ممتازة"
                                 priceLabel="3,850 ر.س" city="الرياض"
                                 timeLabel="قبل ساعة" featured
                                 featuredLabel="مميز"
                                 onToggleFavorite={async () => {}} />
                    <Skeleton variant="card" />
                </View>
                <View style={section}>
                    <Text style={h2}>الأسطح والحالات</Text>
                    <Button variant="secondary" onPress={() => setSheet(true)}>فتح BottomSheet</Button>
                    <Button variant="secondary" onPress={() => setDialog(true)}>فتح Dialog</Button>
                    <Button variant="secondary" onPress={() => push({
                        message: "تم حفظ الإعلان", tone: "success",
                        actionLabel: "تراجع",
                    })}>إظهار Toast</Button>
                    <EmptyState title="لا توجد نتائج" message="كن أول من يعلن في مدينتك"
                                actionLabel="أضف إعلانك" onAction={() => {}} />
                    <ErrorState title="حدث خطأ" message="تعذّر تحميل المحتوى"
                                retryLabel="إعادة المحاولة" onRetry={() => {}} />
                    <Skeleton variant="list" lines={3} />
                </View>
            </ScrollView>
            <BottomSheet open={sheet} onClose={() => setSheet(false)} title="الفلاتر">
                <View style={{ gap: 14 }}>
                    <Select label="الترتيب" valueLabel="الأحدث" onPress={() => {}} />
                    <Button onPress={() => setSheet(false)}>عرض النتائج</Button>
                </View>
            </BottomSheet>
            <Dialog open={dialog} onClose={() => setDialog(false)} title="تأكيد الحذف"
                    actions={(
                        <>
                            <Button variant="secondary" onPress={() => setDialog(false)}>إلغاء</Button>
                            <Button variant="danger" onPress={() => setDialog(false)}>حذف</Button>
                        </>
                    )}>
                هل أنت متأكد من حذف هذا الإعلان؟
            </Dialog>
            <ToastViewport toasts={toasts} onDismiss={dismiss} />
        </View>
    );
}
