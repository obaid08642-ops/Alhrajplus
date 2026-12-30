# فهرس المسارات والجداول (U-101) — مولّد آليًا، لا يُحرَّر يدويًا

المسارات: 657 | الجداول: 174 | يتيم بلا تصنيف: 0

التوليد والفحص: `python3 tools/route_table_index.py --write|--check`.
مسار أو جدول جديد بلا بند/مالك (وجدول بلا فئة احتفاظ) يُفشل الفحص.
فئات الاحتفاظ ملزمة كتصنيف؛ المدد النهائية تُحسم في S25/U-066.

## المسارات حسب المالك

| المالك | البند | عدد المسارات |
|---|---|---|
| account | U-022 | 27 |
| admin | U-014 | 107 |
| agent-api | U-103 | 7 |
| ai-assist | U-035 | 9 |
| analytics | U-092 | 1 |
| app-links | U-070 | 12 |
| auctions | U-007 | 17 |
| auth | U-022 | 44 |
| buying-agent | U-084 | 6 |
| calls | U-027 | 10 |
| cars | U-042 | 2 |
| chat | U-024 | 32 |
| collections | U-035 | 9 |
| cron-jobs | U-102 | 5 |
| deals | U-035 | 1 |
| discovery-feed | U-035 | 2 |
| earned-coins | U-012 | 6 |
| engagement | U-035 | 5 |
| favorites-compare | U-035 | 11 |
| follow | U-035 | 5 |
| free-entities | U-082 | 8 |
| free-section | U-083 | 4 |
| jobs | U-043 | 3 |
| listings | U-037 | 90 |
| locations | U-009 | 14 |
| market-insights | U-046 | 5 |
| media | U-037 | 5 |
| meetup-checklist | U-083 | 2 |
| moderation | U-016 | 5 |
| notifications | U-029 | 13 |
| offers | U-039 | 58 |
| ops | U-064 | 7 |
| real-estate | U-042 | 1 |
| realtime | U-024 | 4 |
| search | U-032 | 16 |
| seller-dashboard | U-046 | 26 |
| seller-profile | U-005 | 11 |
| seo | U-075 | 29 |
| sharing | U-035 | 1 |
| site-config | U-060 | 8 |
| support | U-029 | 7 |
| taxonomy-meta | U-009 | 12 |
| tools-calculators | U-042 | 1 |
| trust | U-019 | 6 |
| waitlist | U-079 | 3 |

## الجداول حسب المالك وفئة الاحتفاظ

| المالك | البند | الاحتفاظ | عدد الجداول |
|---|---|---|---|
| account | U-022 | account | 9 |
| admin | U-014 | audit | 1 |
| admin-ads | U-014 | operational | 1 |
| ai-assist | U-035 | operational | 1 |
| auctions | U-007 | content | 3 |
| auth | U-022 | account | 1 |
| auth | U-022 | security | 14 |
| calls | U-027 | operational | 2 |
| cars | U-042 | reference | 1 |
| chat | U-024 | content | 15 |
| earned-coins | U-012 | ledger | 7 |
| engagement | U-035 | account | 11 |
| free-entities | U-082 | account | 2 |
| free-entities | U-082 | audit | 1 |
| free-section | U-083 | content | 1 |
| listings | U-037 | content | 18 |
| moderation | U-016 | audit | 10 |
| notifications-support | U-029 | content | 9 |
| offers | U-039 | content | 16 |
| offers-tools | U-039 | operational | 11 |
| ops | U-092 | operational | 4 |
| ops-analytics | U-092 | operational | 6 |
| reference-config | U-009 | reference | 3 |
| search | U-032 | operational | 10 |
| seller | U-046 | account | 7 |
| seo | U-075 | operational | 5 |
| trust | U-019 | account | 5 |

التفاصيل الكاملة (كل مسار وجدول بمصدره) في `route-table-index.json` بجانب هذا الملف.
