# حزمة اعتماد الكلمات + مراجعة صفحات الهبوط — للمراجعة البشرية

> التاريخ: 2026-12-10. **لا شيء معتمد أو منشور** — هذه الحزمة تجهيز
> لقرار بشري فقط. الاعتماد/النشر يبقى صفرًا في السجل.
> المصادر: `backend/keywords.py` (سجل حي)،
> `backend/data/keywords_evidence.json` (202 صف أدلة)،
> `backend/seo_surfaces.py` (بوابات الهبوط)، فحص
> `tools/check_keyword_map.py` مُشغَّل اليوم.

## ١) حالة السجل بالأرقام (مُشغَّلة اليوم)

- السجل الحي الآن **2609 صفوف** (كان 2636 عند الإغلاق الأول؛
  كبت ملكية 19 ثم 7 = 26 صف بذرة غير مالكة حُذفت من الخريطة).
- candidate ‏2587 · excluded (علامات منافسين، لا تُستهدف) 22 ·
  **approved/published = 0**.
- بأدلة حقيقية: autocomplete ‏191 + competitor ‏7 = 198؛
  الباقي generated-pending (بذرة تصنيف، غير قابلة للنشر).
- صفوف الأدلة المرشحة 180: جاهزة مسار حقيقي **77**، وأنواع
  مخططة بلا مسار (facet/price-band/district/guide/listing-template)
  **103** — هذه محظورة الاعتماد حتى يوجد مسارها.
- تنبيه صدق: صف «جوالات مستعملة عمان» داخل ملف الأدلة لكن
  فئته generated-pending — ليس جاهز اعتماد رغم ظهوره بالجدول.

## ٢) ازدواج الكلمات: 15 ← 8

- **حُسمت أثاث أطفال ×7** لصالح `furniture/children_furniture`:
  الاسم الرئيسي «أثاث»، ونمط breadcrumb منافس موثق اليوم
  (السوق المفتوح السعودية: منزل وحديقة > الأثاث > أثاث غرف
  اطفال). قسم الأطفال يبقى للتصفح والبحث الداخلي؛ الملكية
  للكلمة فقط. كبت في `SEED_NON_OWNER_SUPPRESSIONS`.
- **بقيت سيكل ×7 + سياكل (KW) — قرار بشري محلي لازم**: مصادر
  اللهجات توثق المعنيين معًا في الخليج — دراجة هوائية
  (SA/AE/KW/QA/BH/OM) ودراجة نارية (AE/BH/KW/QA، وأطلس
  اللهجات: «إطلاقه على الدراجة النارية مسموعة في الكويت»).
  مصر: عجل/موتوسيكل أصلًا. الحسم يحتاج دليل ناطق محلي أو
  بيانات بحث داخلي، لا تخمين. حتى الحسم: لا اعتماد لأي صف
  سيكل، والبحث الداخلي يطابق القسمين.
- تحقق: `check_keyword_map.py` ناجح، 2609 صفًا، **8 تحذيرات**.

## ٣) قائمة الاعتماد المختصرة (أعلى مرشحين لكل دولة × عنقود)

معيار الاختيار: دليل autocomplete، نية transactional، مسار
حقيقي قائم. الاعتماد البشري يراجع: صياغة اللهجة، مطابقة
الهدف لنية الكلمة، وعدم وجود صف معتمد منافس. لا أحجام بحث
مدعاة — الإكمال يثبت الصياغة لا الحجم.
ready=77 planned=103

### AE × cars (1 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| سيارات للبيع في الامارات مستعملة | transactional | country-category | `/category/cars?country_code=AE&sub=cars_used` | autocomplete 2026-12-10 |

### BH × jobs (2 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| وظائف البحرين اليوم | transactional | country-category | `/category/jobs?country_code=BH` | autocomplete 2026-12-10 |
| وظائف البحرين سائق | transactional | jobs-segment | `/jobs/drivers_logistics?country_code=BH` | autocomplete 2026-12-10 |

### EG × cars (11 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| عربيات للبيع في مصر | transactional | country-category | `/category/cars?country_code=EG` | autocomplete 2026-12-10 |
| عربيات للبيع في الاسكندريه | transactional | city-category | `/city/eg-alx-01/cars` | autocomplete 2026-12-10 |
| عربيات للبيع في الغردقه | transactional | city-category | `/city/eg-hurghada/cars` | autocomplete 2026-12-10 |

### EG × jobs (5 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| وظائف خالية بالاسكندرية | transactional | city-category | `/city/eg-alx-01/jobs` | autocomplete 2026-12-10 |
| وظائف خالية في القاهرة بتاريخ اليوم | transactional | city-category | `/city/eg-c-01/jobs` | autocomplete 2026-12-10 |
| وظائف في القاهرة الجديدة | transactional | city-category | `/city/eg-c-01/jobs` | autocomplete 2026-12-10 |

### EG × phones (13 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| موبايلات مستعملة للبيع | transactional | country-category | `/category/phones?country_code=EG&sub=smartphones` | autocomplete 2026-12-10 |
| موبايلات مستعملة للبيع في مصر | transactional | country-category | `/category/phones?country_code=EG&sub=smartphones` | autocomplete 2026-12-10 |
| موبايلات مستعملة للبيع في القاهرة | transactional | city-category | `/city/eg-c-01/phones` | autocomplete 2026-12-10 |

### EG × realestate (1 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| شقق للايجار في القاهرة رخيصة | transactional | city-category | `/city/eg-c-01/realestate` | autocomplete 2026-12-10 |

### KW × cars (3 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| سيارات للبيع في الكويت تويوتا كورولا | exact-spec | make-model | `/model/cars/toyota/corolla?country_code=KW` | autocomplete 2026-12-10 |
| سيارات للبيع في الكويت تويوتا برادو | exact-spec | make-model | `/model/cars/toyota/prado?country_code=KW` | autocomplete 2026-12-10 |
| سيارات للبيع في الكويت تويوتا كامري | exact-spec | make-model | `/model/cars/toyota/camry?country_code=KW` | autocomplete 2026-12-10 |

### KW × jobs (2 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| وظائف الكويت اليوم | transactional | country-category | `/category/jobs?country_code=KW` | autocomplete 2026-12-10 |
| وظائف الكويت سائق | transactional | jobs-segment | `/jobs/drivers_logistics?country_code=KW` | autocomplete 2026-12-10 |

### OM × cars (3 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| سيارات للبيع في مسقط | transactional | city-category | `/city/om-ma-01/cars` | autocomplete 2026-12-10 |
| سيارات للبيع في صلاله | transactional | city-category | `/city/om-za-01/cars` | autocomplete 2026-12-10 |
| سيارات للبيع في عمان رخيصه | transactional | country-category | `/category/cars?country_code=OM` | autocomplete 2026-12-10 |

### OM × phones (1 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| جوالات مستعملة عمان | transactional | country-category | `/category/phones?country_code=OM&sub=smartphones` | generated-pending 2026-12-10 |

### QA × realestate (1 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| شقق للايجار في قطر رخيصة | transactional | country-category | `/category/realestate?country_code=QA&sub=apartment` | autocomplete 2026-12-10 |

### SA × cars (9 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| سيارات للبيع في السعودية | transactional | country-category | `/category/cars?country_code=SA` | autocomplete 2026-12-10 |
| سيارات للبيع الرياض | transactional | city-category | `/city/sa-ruh/cars` | autocomplete 2026-12-10 |
| سيارات مستعملة للبيع في جدة رخيصة | transactional | city-category | `/city/sa-jed/cars` | autocomplete 2026-12-10 |

### SA × jobs (6 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| وظائف الرياض | transactional | city-category | `/city/sa-ruh/jobs` | autocomplete 2026-12-10 |
| وظائف جدة | transactional | city-category | `/city/sa-jed/jobs` | autocomplete 2026-12-10 |
| وظائف المدينة المنورة | transactional | city-category | `/city/sa-med/jobs` | autocomplete 2026-12-10 |

### SA × phones (7 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| جوالات مستعملة رخيصة | transactional | country-category | `/category/phones?country_code=SA&sub=smartphones` | autocomplete 2026-12-10 |
| جوالات مستعملة للبيع في الرياض | transactional | city-category | `/city/sa-ruh/phones` | autocomplete 2026-12-10 |
| جوالات مستعملة للبيع في المدينة المنورة | transactional | city-category | `/city/sa-med/phones` | autocomplete 2026-12-10 |

### SA × realestate (12 جاهزة مسار)
| الكلمة | النية | نوع الصفحة | الهدف | الدليل |
|---|---|---|---|---|
| شقق للايجار جدة | transactional | city-category | `/city/sa-jed/realestate` | autocomplete 2026-12-10 |
| شقق للايجار الرياض | transactional | city-category | `/city/sa-ruh/realestate` | autocomplete 2026-12-10 |
| شقق للايجار الدمام | transactional | city-category | `/city/sa-dmm/realestate` | autocomplete 2026-12-10 |

## TOP20 TARGETS
| `/category/realestate?country_code=EG&sub=apartment` | 25 |
| `/category/jobs?country_code=SA` | 12 |
| `/category/jobs?country_code=EG` | 11 |
| `/category/realestate?country_code=AE&sub=apartment` | 9 |
| `/category/realestate?country_code=SA&sub=apartment` | 8 |
| `/category/realestate?country_code=QA&sub=apartment` | 8 |
| `/category/phones?country_code=EG&sub=smartphones` | 7 |
| `/category/jobs?country_code=BH` | 6 |
| `/category/cars?country_code=SA&sub=cars_used` | 5 |
| `/category/cars?country_code=EG&sub=cars_used` | 5 |
| `/city/sa-ruh/realestate` | 5 |
| `/category/phones?country_code=SA&sub=smartphones` | 5 |
| `/category/cars?country_code=SA` | 4 |
| `/category/cars?country_code=AE` | 3 |
| `/city/eg-c-01/jobs` | 3 |
| `/category/jobs?country_code=KW` | 3 |
| `/model/cars/toyota/camry?country_code=SA` | 2 |
| `/category/cars?country_code=EG` | 2 |
| `/model/cars/hyundai/elantra?country_code=EG` | 2 |
| `/category/cars?country_code=KW` | 2 |

## ٤) مراجعة أهم 20 صفحة هبوط (الأكثر استهدافًا بالأدلة)

الجدول أعلاه (TOP20) هو ترتيب الاستهداف. حكم الجودة من
الكود والبيانات — لا مخزون حي متاح محليًا، فالحكم على
البوابة والبنية لا على الفهرسة الفعلية:

| نوع الصفحة | بوابة الفهرسة (إعلانات/بائعين مميزين) | الحكم |
|---|---|---|
| country-category | 10/3 | بنية جاهزة؛ أغلب أهداف TOP20 من هذا النوع |
| city-category | 8/3 | جاهزة؛ كبسولة حقائق محلية شرط |
| make-model | 8/3 | جاهزة؛ كامري/إلنترا بالأدلة |
| city-make-model | 5/2 | جاهزة |
| jobs-segment / jobs-city | 8/2 · 5/2 | جاهزة |
| answer-cheapest/best | 8/3 + عينة مسعّرة ≥5 | جاهزة، خارج sitemap حتى مخزون حي |

قائمة فحص المراجع البشري لكل صفحة من العشرين:
- [ ] العنوان/H1 بصياغة لهجة الدولة (عربيات/جوالات/شقق) لا فصحى جامدة
- [ ] كبسولة حقائق: عدد دقيق، وسيط/مدى عند ≥5 مسعّرة فقط، تاريخ تحديث فعلي
- [ ] تحت البوابة = noindex وخارج sitemap (مثبت باختبار S3)
- [ ] صفر مخزون = 404 بوت / حالة فارغة إنسان
- [ ] روابط داخلية من صفوف البوابة نفسها، لا يتامى مفهرسة
- [ ] hreflang للمكافئات المفهرسة فقط، عزل دولة صارم
- [ ] لا وعود سعر/راتب من عينة رقيقة، لا تقييمات وهمية

ملاحظة تركيز: `/category/realestate?country_code=EG&sub=apartment`
وحدها هدف 25 صف دليل — أغلبها facet/price-band مخططة؛
اعتمادها كلها على هب واحد يصنع ازدواجًا داخليًا، فالاعتماد
يبدأ بصفوف country-category/city-category منها فقط.

## ٥) خطوات الاعتماد البشري المقترحة

1. مراجعة القائمة المختصرة دولة×عنقود، اعتماد دفعة أولى
   صغيرة (SA/EG سيارات/عقارات/وظائف/هواتف).
2. حسم سيكل بدليل محلي لكل دولة خليجية.
3. لا اعتماد لأنواع مخططة قبل مساراتها، ولا لصفوف
   generated-pending أبدًا.
4. بعد دومين حي: ربط GSC/Bing وقياس فعلي قبل توسيع الاعتماد.
