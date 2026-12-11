# Smoke round 13 — closure

Commits: `734a3fc` (A OAuth browser binding), `255aa85` (B user/
follow/search/employers), `74a83bb`+`d0f8ca5` (C admin listings/
reports/notifications + geo/seo/static), plus coordinator smoke
integration. No GitHub writes.

## Coverage
Smoke 439 → **459/459** (+20 checks). Slices audited 18 (B) + 39
(C) routes plus all six OAuth callbacks (A); AST coverage was
234/413 = 56.7% at round 12 — round-13 families were largely
previously uncovered, putting coverage at roughly two-thirds
(estimate; exact AST recount not rerun this round).

## A. OAuth login-CSRF closed
State bound to initiating browser: hashed binder in per-provider
httpOnly Secure SameSite=None cookie (Lax withheld on Apple/X/Snap
cross-site POST callbacks; Partitioned would be withheld at check
time — documented in code), top-level start bounce to canonical
callback host, all six callbacks verify before claiming state,
missing/mismatch/legacy fails closed without consuming the row.
Fragment/deep-link token injection closed web (pending marker)
and mobile (state echo + app-side marker; cookie-exempt by
topology, documented). Deploy backend+web together; new mobile
only after backend.

## B. User/follow/search/employers
Banned employer profile + raw custom_fields contact leak + block
gate; job-application status garbage→400, atomic transitions,
screening freeze after first application, country-scoped inbox/
applicants/my-applications (resume PII), duplicate-apply unique
index, resume userinfo phishing refused; following hides banned/
blocked; search log foreign-country no-op, results-vote dedupe,
history country scope + delete semantics, search_history unique
index now includes country (second-market log 500 fixed).

## C. Admin/geo/seo/static
Admin listing view was blanking moderation/flags via public scrub
— admin-specific scrub now; explicit unsupported country 422
everywhere (no silent SA fallback); approve/reject state guards +
discovery refresh; bulk-delete validation; reports projection +
close stamps; broadcast blank/bad-URL 422, admin-scoped
idempotency; schedule naive send_at 400; admin SEO allowlist;
geo bounded caches + lang strict + search country post-filter;
seo_data rate bucket; static-pages lang strict + cache headers.

## Verification (actually run)
Smoke **459/459**; slice tests 85 passed (13A+13B+13C+smoke12
auth+jobs+admin reports); guards wiring 386/301/0 broken, SEO
58/58, i18n, speed OK (175.6KB); CRA build exit 0. Integration
conflict (rate-limit table) resolved as union of both slices.

## Honest remainder
Other user DELETE families (listing/buy-request/chat/favorites/
draft deletes) not in this slice; geo districts bbox cross-border
fallback; broadcast all-target cross-country by design; IndexNow
lock in-process; legacy job_applications without country_code
hidden from inbox (backfill if prod rows exist); no live Mongo/
browser/device run; name/domain owner-deferred.
