# جرد S24 — تقاعد Python وأدوات ووثائق وازدواج (مولّد آليًا)

التوليد/الفحص: `python3 tools/backend_truth_inventory.py --write|--check`.

## U-114: فرق مسارات Python

- Decorators مقاسة الآن في `backend/*.py`: **647** (api_route=32, delete=45, get=296, patch=9, post=230, put=33, websocket=2).
- عقود `workers/contracts/routes.json` التاريخية: **611** (609 + reveal-contact + market-gap، 2026-12-24).
- الفرق مفسَّر: العقود لقطة 2026-12-24 من server/locations/kyc فقط، بينما العدّ الحالي يشمل كل وحدات backend/*.py وما أُضيف بعد اللقطة؛ و`api_route` الواحد يخدم GET+HEAD. اللقطات موسومة تاريخية في `workers/contracts/README.md` ولا تُقرأ كحقيقة حالية — الحقيقة هي فهرس Workers U-101.
- أداة ترحيل Mongo→D1 (`workers/tools/migration/migrate.py`): **لا تُستعمل على إنتاج** قبل تجربة على نسخة غير إنتاج بعدّات وبصمات (S25/U-066)؛ وجودها لا يعني أن ترحيلًا حدث.

## U-111: وحدات Python — قرار لكل وحدة

الوحدات: 91. القرار الموحد: **متقاعدة مع Python/Mongo** — لا عميل ويب/موبايل عليها (حارس التوصيل U-065 يفحص Workers فقط)، لا نشر لها (Render/Cloud Run/Firebase معطلة/مؤرشفة)، والكود باقٍ أرشيفًا مرجعيًا بلا حذف أعمى حتى قرار حذف مالك بعد إثبات حي. وحدات الأمان (`chat_safety.py`/`chat_blocking.py`) سطح أمان متقاعد: نظيرها الحي في Workers (chat/content-flags) هو المعتمد، ولا يُعاد تفعيل Python لأي منها. أي فجوة سلوك تظهر تُبنى في Workers ببندها، لا بإحياء وحدة Python.

`adjacent_features.py`, `ai_orchestrator.py`, `ai_suggestions.py`, `ai_usage_report.py`, `ai_validate_locations.py`, `alert_dispatch.py`, `audit_locations_data.py`, `build_locations_data.py`, `car_files.py`, `catalogs.py`, `chat_blocking.py`, `chat_hub.py`, `chat_safety.py`, `chat_upgrade.py`, `cleanup_legacy_demo_360.py`, `coins_economy.py`, `counter_batch.py`, `country_policy.py`, `decision_numbers.py`, `demand_dispatch.py`, `demand_events_backfill.py`, `demand_signal.py`, `dialect_ar.py`, `edge_cache.py`, `fill_coords_geonames.py`, `fill_coords_osm.py`, `fraud_detection.py`, `fraud_linkage.py`, `free_growth.py`, `i18n_data.py`, `job_applications.py`, `keywords.py`, `kyc_verification.py`, `listing_archive.py`, `listing_drafts.py`, `listing_format.py`, `live_infra.py`, `llm_shim.py`, `locations.py`, `locations_core.py`, `market_gap.py`, `masked_numbers.py`, `master_egypt_parser.py`, `master_gulf_parser.py`, `media_probe.py`, `media_storage.py`, `migrate_locations.py`, `migrate_taxonomy.py`, `migration_leftovers.py`, `monitoring_service.py`, `no_payments.py`, `notification_engine.py`, `notification_i18n.py`, `novel2.py`, `novel3.py`, `novel_features.py`, `observability.py`, `phone_privacy.py`, `possession_ocr.py`, `price_drop_digest.py`, `price_position.py`, `public_replies.py`, `push_service.py`, `reaudit_gaps.py`, `recompute_location_path.py`, `reindex_search_blob.py`, `responder_rank.py`, `safety_copy.py`, `scale_foundation.py`, `scale_layer.py`, `scale_migrate.py`, `scale_worker.py`, `search_engine.py`, `security_ops.py`, `seed_data.py`, `seed_locations.py`, `seller_events_batch.py`, `seller_filters.py`, `seller_ops.py`, `seo_guides.py`, `seo_s5.py`, `seo_submitter.py`, `seo_surfaces.py`, `server.py`, `site_config.py`, `site_controls.py`, `taxonomy.py`, `taxonomy_validation.py`, `trust_core.py`, `trust_lifecycle.py`, `trust_sweep.py`

## U-104: أدوات tools/scripts

الأدوات: 82. كل أداة مصنفة: حارس مربوط، اختبار حارس، فحص يدوي/جاهز CI، مسبار staging، أداة حمل (staging فقط)، أو مدمّرة يدوية (شجرة نظيفة + مراجعة diff، أبدًا CI). قوائم سماح wiring/seo مراجعة في S24: wiring أُعيد بناؤها على Workers (`tools/wiring_allowlist.json`) والقديمة مؤرشفة.

| الأداة | التصنيف |
|---|---|
| `scripts/add_web_i18n_entries.py` | manual-destructive (clean tree + diff review, never CI) |
| `scripts/audit_api_parity.py` | check (manual/CI-ready, not in S24 gate set) |
| `scripts/audit_i18n_keys.py` | check (manual/CI-ready, not in S24 gate set) |
| `scripts/ensure_tr_import.py` | manual-destructive (clean tree + diff review, never CI) |
| `scripts/extract_arabic.py` | manual-destructive (clean tree + diff review, never CI) |
| `scripts/staging_auth_country_smoke.py` | staging/live probe (manual, owner environment) |
| `scripts/staging_country_smoke.py` | staging/live probe (manual, owner environment) |
| `scripts/staging_phase3_country_acceptance.py` | staging/live probe (manual, owner environment) |
| `scripts/test_audit_api_parity.py` | guard unit test |
| `scripts/test_live_chat_ws.py` | staging/live probe (manual, owner environment) |
| `scripts/test_live_country_isolation.py` | staging/live probe (manual, owner environment) |
| `scripts/translate_strings.py` | manual-destructive (clean tree + diff review, never CI) |
| `scripts/wrap_arabic_with_tr.py` | manual-destructive (clean tree + diff review, never CI) |
| `scripts/wrap_js_calls.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/analyze_catalog.py` | manual utility (documented here, no CI) |
| `tools/api_contract_scan.py` | manual utility (documented here, no CI) |
| `tools/audit_translation_quality.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/backend_truth_inventory.py` | guard (S24 gate set / ready CI) |
| `tools/backfill_media_hashes.py` | manual utility (documented here, no CI) |
| `tools/backfill_seller_type_declared.py` | manual utility (documented here, no CI) |
| `tools/bench_scale_layer.py` | load tool (staging only, never production) |
| `tools/bundle_report.py` | manual utility (documented here, no CI) |
| `tools/check_a11y_labels.py` | guard (S24 gate set / ready CI) |
| `tools/check_aso_metadata.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_coverage.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_crawler_logs.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_deploy_env.py` | guard (S24 gate set / ready CI) |
| `tools/check_design_consistency.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_design_tokens.py` | guard (S24 gate set / ready CI) |
| `tools/check_i18n_coverage.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_i18n_guard.py` | guard (S24 gate set / ready CI) |
| `tools/check_indexing_times.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_keyword_map.py` | guard (S24 gate set / ready CI) |
| `tools/check_keyword_refresh.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_llms_txt.py` | guard (S24 gate set / ready CI) |
| `tools/check_migration_numbers.py` | guard (S24 gate set / ready CI) |
| `tools/check_old_brand.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_secrets.py` | guard (S24 gate set / ready CI) |
| `tools/check_seo_guard.py` | guard (S24 gate set / ready CI) |
| `tools/check_seo_quotas.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_speed_budget.py` | guard (S24 gate set / ready CI) |
| `tools/check_thin_landing.py` | check (manual/CI-ready, not in S24 gate set) |
| `tools/check_touch_targets.py` | guard (S24 gate set / ready CI) |
| `tools/check_wiring.py` | guard (S24 gate set / ready CI) |
| `tools/citation_measure.py` | manual utility (documented here, no CI) |
| `tools/coins_balance_sim.py` | manual utility (documented here, no CI) |
| `tools/gen_category_icons.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/gen_citation_questions.py` | manual utility (documented here, no CI) |
| `tools/gen_dialect_review_pack.py` | manual utility (documented here, no CI) |
| `tools/generate_brand_assets.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/i18n_mobile.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/i18n_source.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/load_burst.py` | load tool (staging only, never production) |
| `tools/load_guard.py` | load tool (staging only, never production) |
| `tools/load_http.py` | load tool (staging only, never production) |
| `tools/load_local.py` | load tool (staging only, never production) |
| `tools/route_coverage.py` | manual utility (documented here, no CI) |
| `tools/route_gap_scan.py` | manual utility (documented here, no CI) |
| `tools/route_table_index.py` | guard (S24 gate set / ready CI) |
| `tools/seo_monthly_report.py` | manual utility (documented here, no CI) |
| `tools/smoke_local.py` | staging/live probe (manual, owner environment) |
| `tools/split_translations.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/sync_site_domain.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/sync_static_pages.py` | manual-destructive (clean tree + diff review, never CI) |
| `tools/test_auction_end_compat.py` | guard unit test |
| `tools/test_check_a11y_labels.py` | guard unit test |
| `tools/test_check_deploy_env.py` | guard unit test |
| `tools/test_check_design_consistency.py` | guard unit test |
| `tools/test_check_i18n_guard.py` | guard unit test |
| `tools/test_check_keyword_refresh.py` | guard unit test |
| `tools/test_check_migration_numbers.py` | guard unit test |
| `tools/test_check_secrets.py` | guard unit test |
| `tools/test_check_seo_guard.py` | guard unit test |
| `tools/test_check_speed_budget.py` | guard unit test |
| `tools/test_check_thin_landing.py` | guard unit test |
| `tools/test_check_touch_targets.py` | guard unit test |
| `tools/test_check_wiring.py` | guard unit test |
| `tools/test_citation_s4.py` | guard unit test |
| `tools/test_load_guard.py` | guard unit test |
| `tools/test_route_table_index.py` | guard unit test |
| `tools/test_seo_s6.py` | guard unit test |
| `tools/test_split_translations.py` | guard unit test |

## U-105: وثائق ادعاء الإغلاق

- ملفات Markdown في الريبو: 411 (docs/=213 ملفًا، جذر=82، audit_artifacts/=68، test_reports/=0، أخرى=48).
- القاعدة الحاكمة من S24: **لا وثيقة ادعاء إغلاق/جاهزية قديمة دليلٌ حالي**. الدليل الحالي الوحيد: بوابات مشغّلة بأرقام على commit بعينه + فهرس U-101 + حارس توصيل U-065 + سجل البنود عند المالك. `DEPLOYMENT.md` موسوم منسوخًا في رأسه؛ بقية وثائق الإغلاق التاريخية تُقرأ كأرشيف بتاريخها لا كحالة. أي ادعاء DONE جديد بلا بوابة مشغّلة = ادعاء كاذب ممنوع.

## U-117: ازدواج مصادر البيانات/الترجمة

- `data/EG.txt` md5=71aa5042 = `backend/data/EG.txt` md5=71aa5042 (نسخة مطابقة).
- `data/egypt_master.json` md5=f4fed3ae ≠ `backend/data/egypt_master.json` md5=eecc3356 (متباعدان — لا يُعتمد أيٌّ منهما مصدر إنتاج).
- مصدر الحقيقة المعلن: بيانات المواقع/الفئات الحية في D1 (هجرات/بذور Workers)؛ ملفات data/ وbackend/data أرشيف مصدر تاريخي، وتراخيص/إسناد OSM/GeoNames بند U-106/S25. ترجمات الويب: `frontend/src/i18n`؛ الموبايل: `mobile/src/i18n`؛ أي نسخة أخرى مولّدة أو أرشيف لا تُحرَّر يدويًا.
