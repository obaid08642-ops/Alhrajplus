// Explainable recommendation/similar reason codes from the API,
// localized for the chip under a card. Unknown codes render nothing
// (never a raw code, never a guessed claim). `tr` is injected so the
// literal Arabic keys stay visible to the i18n sync scan.
export function recommendationReasonLabel(code, tr) {
    if (typeof tr !== "function") return "";
    switch (code) {
        case "followed_seller": return tr("لأنك تتابع هذا البائع");
        case "followed_category": return tr("لأنك تتابع هذا القسم");
        case "your_interests": return tr("قريب من اهتماماتك");
        case "similar_to_saved": return tr("يشبه إعلانات حفظتها");
        case "saved_search": return tr("يطابق بحثك المحفوظ");
        case "your_city": return tr("في مدينتك");
        case "near_you": return tr("قريب منك");
        case "nearby": return tr("قريب منك");
        case "featured": return tr("مميز");
        case "fresh": return tr("جديد");
        case "trending": return tr("رائج الآن");
        case "category": return tr("من نفس القسم");
        case "same_model": return tr("نفس الموديل");
        case "same_brand": return tr("نفس الماركة");
        case "same_category": return tr("نفس القسم");
        case "related_category": return tr("قسم قريب");
        case "same_city": return tr("في نفس المدينة");
        case "same_region": return tr("في نفس المنطقة");
        case "similar_price": return tr("سعر قريب");
        case "trusted_seller": return tr("بائع لديه رقم تواصل");
        default: return "";
    }
}

// First explainable reason on a listing payload, or "".
export function firstReasonLabel(listing, tr, field = "recommended_reasons") {
    const reasons = listing && Array.isArray(listing[field])
        ? listing[field] : [];
    for (const code of reasons.slice(0, 4)) {
        const label = recommendationReasonLabel(code, tr);
        if (label) return label;
    }
    return "";
}
