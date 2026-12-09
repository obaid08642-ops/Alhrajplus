# i18n stable-key migration — plan

Status: proposed. The translation *content* problem is solved (canonical
web table, `tools/i18n_source.py` guard, mobile generated from it by
`tools/i18n_mobile.py`). What remains is the *key* problem: keys are the
Arabic sentences themselves, in all three tables (web JSON, mobile
STRINGS, backend `i18n_data.py` labels).

## Why change at all

- Any Arabic copy edit silently orphans every translation of that key.
- Keys with punctuation/emoji/newlines are fragile in tooling and diffs.
- Translators and the `i18n-guard` workflow reason about sentences, not
  string identity.

## Why not a big-bang rename

~1,300 keys × every `tr()`/`t()` call site across web, mobile and
backend, with no runtime test coverage for most screens. A rename that
misses one call site degrades that label to the raw key — worse than the
current state.

## Migration path (incremental, reversible at every step)

1. **Alias map first.** Generate `i18n_key_aliases.json`: stable key
   (`home.hero.title` style, grouped by surface) → current Arabic key.
   Human review of the generated names is the only manual gate.
2. **Dual lookup.** `tr()` resolves stable key → alias → Arabic key →
   translations, falling back to today's behaviour. Zero call-site
   changes; both key forms work indefinitely.
3. **Codemod per surface.** Rewrite call sites surface by surface
   (web pages, then mobile screens, then backend labels), one PR per
   surface, verifying with the i18n guard that every rewritten key
   resolves to the identical string in all 6 languages.
4. **Freeze the old form.** Once a surface is migrated, the guard
   rejects new Arabic-sentence keys on that surface.
5. **Drop aliases last**, only after all surfaces migrate and one full
   release cycle passes with dual lookup in production.

## Non-goals

- Retranslation: values move verbatim; wording changes are separate PRs.
- Backend `i18n_data.py` category/option labels can migrate last — they
  are data-shaped, not call-site-shaped, and convert mechanically in
  step 3.
