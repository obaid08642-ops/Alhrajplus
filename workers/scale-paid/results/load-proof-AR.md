# إثبات حمل محلي — نتائج فعلية (محلي ≠ إنتاج)

التاريخ: 2026-12-23T06:50:11.250Z · Node v24.22.1 · 90,000 إعلان في 18 شارد

| الاختبار | عملية | عملية/ثانية | p50 ms | p95 ms | p99 ms |
|---|---:|---:|---:|---:|---:|
| shard-router fnv1a | 200,000 | 1,318,653 | 0 | 0 | 0.003 |
| indexed search page 20 rows (routed) | 20,000 | 17,990 | 0.044 | 0.082 | 0.115 |
| listing detail by PK | 50,000 | 49,657 | 0.014 | 0.029 | 0.041 |
| ANTI-PATTERN unindexed LIKE scan | 2,000 | 11,148 | 0.089 | 0.133 | 0.233 |
| single insert (publish) | 10,000 | 37,703 | 0.011 | 0.145 | 0.247 |
| cache hit lookup (90% hit mix) | 200,000 | 1,041,722 | 0 | 0.001 | 0.003 |

## نموذج طابور D1 (تحليلي)

افتراض: viral hour EG 1,440 rps reaching D1, 1ms indexed query, mu=1,000 qps per D1

- شارد واحد: استخدام 1.44 ← UNSTABLE (queue grows)
- 8 شاردات مصر: استخدام 0.18، متوسط زمن 1.22ms
- 8 شاردات + كاش 90%: استخدام 0.018، متوسط زمن 1.02ms

## حدود صريحة

- Local single-core in-memory SQLite; no network, TLS, edge, D1 replication or DO hibernation measured
- Node loop is serial: ops/sec is per-core query-shape capacity, NOT concurrent-user proof
- Production gate: k6 staging test at 2x expected peak + D1 rows_read audit before ad spend
