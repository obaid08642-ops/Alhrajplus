# S27 — تعليمات المالك الدقيقة لملف `.github/workflows/e2e-mobile.yml`

> الوكيل لا يملك صلاحية `workflow`، فلم يُعدَّل الملف في شريحة S27 ولم يُدَّعَ تعديله.
> هذه الوثيقة هي خطوات المالك الحرفية. بعد تطبيقها يصبح
> `node mobile/tests/test_e2e_workflow_owner_gate.cjs` أخضر (هو أحمر عمدًا قبلها).
> لا تضع أي سر في الشات أو في الملف؛ الأسرار تُزرع في GitHub Secrets فقط.

## 1) متغيرات وأسرار GitHub (مرة واحدة)

`Settings → Secrets and variables → Actions`:

Variables:
- `E2E_MOBILE_ENABLED` = `true`
- `E2E_BACKEND_URL` = عنوان staging فقط بصيغة `https://<staging-host>` (بدون `/api` في النهاية؛ التطبيق يضيفها). ممنوع الإنتاج.

Secrets (حساب staging قابل للحذف فقط — يُبذر بـ `mobile/scripts/seed-e2e-staging.mjs`):
- `E2E_EMAIL`
- `E2E_PASSWORD`
- `E2E_SELLER_ID`
- `E2E_SEED_MSG_TEXT`
- `E2E_LISTING_ID` (اختياري)

زرع البذرة محليًا قبل أول تشغيل full:

```bash
E2E_BACKEND_URL=https://<staging-host>/api \
E2E_SEED_PASSWORD='<كلمة سر حساب staging القابل للحذف>' \
node mobile/scripts/seed-e2e-staging.mjs
```

السكريبت يرفض مضيفي الإنتاج، وينشئ/يحدّث حسابي buyer/peer ورسالة البذرة،
ويطبع القيم الأربع لزرعها كأسرار. يلزم أيضًا في staging: إعلان واحد على الأقل
في الخلاصة (flow 03) وإعلان برقم هاتف ظاهر (flow 156).

## 2) تعديلات الملف — خمسة مواضع حرفية

### أ) إلغاء fallback الإنتاج (قسم `env:` العلوي)

استبدل:

```yaml
  EXPO_PUBLIC_BACKEND_URL: ${{ vars.E2E_BACKEND_URL || 'https://alhrajplus.onrender.com' }}
```

بـ:

```yaml
  EXPO_PUBLIC_BACKEND_URL: ${{ vars.E2E_BACKEND_URL }}
```

والتعليق فوقه يصبح: staging إلزامي؛ الفراغ يُفشل البناء في خطوة الحارس أدناه، لا fallback للإنتاج أبدًا.

### ب) خطوة حارس staging في بداية كل job (`syntax` و`android` و`ios`)

بعد خطوة `actions/checkout@v4` مباشرة أضف:

```yaml
      - name: Require staging backend (fail closed, never production)
        run: |
          if [ -z "${{ vars.E2E_BACKEND_URL }}" ]; then
            echo "::error::E2E_BACKEND_URL variable is unset; set it to the staging backend"
            exit 1
          fi
          case "${{ vars.E2E_BACKEND_URL }}" in
            *shaary.net*|*onrender.com*)
              echo "::error::E2E_BACKEND_URL points at production; staging only"
              exit 1 ;;
          esac
```

### ج) بوابات ثابتة رخيصة داخل job `syntax` قبل Maestro

بعد خطوة `Install Maestro CLI (pinned)` وقبل `Check flow syntax` أضف:

```yaml
      - uses: actions/setup-node@v4
        with:
          node-version: "22"
          cache: yarn
          cache-dependency-path: mobile/yarn.lock
      - name: Mobile contracts + hooks + api-contract + Maestro static guard
        run: |
          corepack enable
          yarn --cwd mobile install --frozen-lockfile
          node mobile/scripts/run-mobile-contracts.cjs
          node mobile/scripts/check-hooks-order.js
          node mobile/scripts/verify_api_error_contract.cjs
          python3 mobile/scripts/check-maestro-static.py
          node mobile/tests/test_e2e_workflow_owner_gate.cjs
```

ملحوظة: `run-mobile-contracts.cjs` يستثني بوابة المالك من عدّه لكنه يطبع حالتها؛
السطر الأخير يجعلها بوابة صريحة بعد تطبيق هذه الوثيقة.

### د) سر رسالة البذرة في jobي `android` و`ios`

في قسم `env:` لكلٍّ منهما، بعد سطر `E2E_SELLER_ID` أضف حرفيًا:

```yaml
      E2E_SEED_MSG_TEXT: ${{ secrets.E2E_SEED_MSG_TEXT }}
```

بدونه تفشل flows 158/161 في full suite حتمًا (المتغير لا يصل Maestro).

### هـ) iOS يستدعي runner التكافؤ بدل تدفقين inline

في job `ios`، خطوة `Boot simulator, install app, run Maestro flows`:
احذف كتلة `if [ "$SUITE" = "full" ] ... else ... fi` كلها (التي تشغّل
`01-home-browse` و`02-search-category` فقط في guest) واستبدلها بسطر واحد:

```yaml
          SUITE="$SUITE" bash mobile/scripts/run-maestro-ios.sh "$DEVICE"
```

يبقى ما قبلها كما هو (اختيار DEVICE، boot، install، `mkdir -p maestro-output`).
بهذا يشغّل iOS نفس 147 تدفق guest بنفس ترتيب Android، وفي full كل التدفقات
مع فحص fail-closed للأسرار الأربعة — لا iOS مختصر ولا skipped.

## 3) أول تشغيلين مطلوبين للإغلاق (لا يُدَّعى قبل حدوثهما)

1. `Actions → e2e-mobile → Run workflow`: `platform=android, suite=guest`
   ثم `platform=android, suite=full`. أي فشل: اسم التدفق الفاشل من
   `maestro-output/maestro-console.txt` في الـartifact، ويُصلح من جذره
   بلا إضعاف تأكيدات (لا `optional: true` جديدة، لا حذف assert).
2. `platform=ios, suite=guest` ثم `suite=full` — أول جولة iOS كاملة.
3. أعد التشغيل حتى جولة خضراء كاملة لكل منصة، واحفظ روابط التشغيلات
   وأسماء الـartifacts في محضر إغلاق المرحلة 6.

## 4) ما لا يغلقه هذا الملف

- أجهزة حقيقية (Android + iPhone): رحلة بائع، مكالمة مقفولة، إشعار،
  chat media/search، كاميرا/QR، offline فعلي — مصفوفة القبول في
  `docs/S27-E2E-ACCEPTANCE-MATRIX-AR.md`. المحاكي/السميولاتور لا يُسمى جهازًا.
- تثبيت actions بالـSHA و`curl | bash` لتثبيت Maestro: تحسين سلسلة توريد
  لاحق بيد المالك أيضًا (تدقيق 04 §4)، لا يحجب أول جولة خضراء.
