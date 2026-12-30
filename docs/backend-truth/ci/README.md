# CI جاهز — خطوة مالك (محجوب صلاحية workflows)

تكامل الوكيل لا يستطيع كتابة `.github/workflows/*` (403 مثبت، U-125)،
لذلك ملف العقد جاهز هنا ولا يُدّعى أنه يعمل في CI قبل تركيبه.

## التركيب (دقيقة واحدة)

1. انسخ `contract-guard.yml` إلى `.github/workflows/contract-guard.yml`
   في نفس الفرع قبل الدمج أو في commit مالك على main.
2. ادفع؛ يجب أن يظهر workflow باسم `contract-guard` أخضر على PR.
3. فعّل branch protection: اشترط نجاح `workers-contracts` قبل الدمج
   (Settings → Branches → Require status checks).

## ماذا يشغّل

فهرس U-101، جرد backend-truth، حارس توصيل U-065، اختبارات الحراس،
حراس أسرار/هجرات، اختبارات Workers كاملة + typecheck على Node 22.
لا أسرار مطلوبة. أي كسر مسار عميل أو مسار/جدول يتيم يُفشل PR.
