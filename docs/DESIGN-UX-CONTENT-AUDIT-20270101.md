# Design / UX / content audit — all screens (2027-01-01)

Base: `36fd1fda` (PR #733 tree). Branch
`slice/design-ux-content-audit-20270101`, isolated worktree.
No push/PR/merge by the agent. Posting/search internals were left
to their parallel teams except where a defect touched other screens.

## Coverage denominators

- Web: 43/43 page files + 311/311 source files inventoried
  (433 fields: 157 text-ish inputs, 98 selects, 57 number,
  32 textareas, rest checkbox/file/date/etc.).
- Mobile: 32/32 screen files + 191/191 source files inventoried
  (181 `TextInput`).
- Every unique placeholder classified (137 web / 81 mobile):
  prose (messages, descriptions, reasons) stays free text;
  classified choices (city, category, brand, model, year, trim,
  country) must be lists — that classification found the defects
  below. Guards run: touch targets, design consistency, design
  tokens, a11y labels, i18n guard.
- This is code-level proof, not device/visual proof.

## Defects fixed at the root

1. **City was free text** (never matched the canonical `name_ar`
   the backend filters on → silent zero results / entities in
   nonexistent cities): new DB-backed searchable dropdowns
   `CityPicker` (web) / `CityPickerMobile`, reading
   `GET /locations/children?level=adm2`, with loading / error+retry /
   empty / clear states, 48–52px targets, and country-switch
   clearing (isolation). Wired into: web entities create+edit,
   web free-section filter, mobile entities create, mobile
   register (optional city; field order now matches its toggle
   label: phone → city → referral), and mobile free-section,
   which had **no city filter at all** (parity gap) and showed
   load errors as "empty" — now a distinct error state with retry.
   Entity cards on mobile now show the city like web.
2. **Mobile market report demanded hand-typed English slugs**
   (category/brand/model/city_id, lowercased before sending).
   Now: category select from `/meta/categories`, brand/model
   selects from `/meta/catalog/{cars,phones}` (hidden for other
   categories, cascade reset), city from the DB city picker
   (sends node id). Run button renamed معاينة → عرض.
3. **My-car file**: mobile brand/model/year were free text with
   raw English accessibility labels (`brand`, `mileage_km`…);
   web trim/year were free text and a stale model/trim survived
   a brand change. Both now use catalog lists + year list,
   cascade reset, Arabic labels, numeric keyboard for mileage,
   submit disabled until brand+model, 48px fields/buttons
   (shared `inputCls`/style variables hid ~38px heights from
   the touch guard).
4. **Trade-in** asked for one free-text "your car (brand, model,
   year)": now brand/model/year pickers composing the same
   `trade_in_title` string the API already accepts (web+mobile).
   Mobile panel also had no accessibility labels, 12px body
   text, and sub-48px input/button — fixed.
5. **Admin country filters** (listings/users/visitors) made the
   admin type a 2-letter code ("الدولة مثل SA"): now selects of
   the 7 supported countries (`COUNTRIES` exported from
   CountryContext as the single source).
6. **Waitlist category** (Novel3 hub, web+mobile) was free text
   with aria-label "حقل": now a `/meta/categories` select.
   The same hub duplicated the listing picker with a raw
   listing-ID text field beside it — removed on both platforms.
7. **Mislabelled junk-drawer actions** (ReauditGaps, web+mobile):
   three different actions all labelled معاينة, a search button
   labelled احسب, an entity-name input labelled "مجموعات مشتركة"
   with no placeholder — and worst, a "طلبات الاستبدال" button
   that **POSTed a fake trade-in with value 0** against the
   selected listing. Fake action deleted (the real trade-in
   panel lives on listing detail); renew is now honestly
   "جدولة تجديد غدًا" with notice "جُدول التجديد"; search is بحث;
   entity lookup is عرض with a labelled input.
8. **Silent no-op creates**: entity create (web+mobile) did
   nothing when the name was under 3 chars — button now disabled
   in that state instead of pretending to work.
9. **Touch/font floors hidden in variables**: home carousel CTA
   40→48px, post step label 11→12px (last sub-12 type in mobile),
   BuyingAgent/Adjacent/EmployerProfile shared input classes
   raised to `min-h-12`.

## Verified clean (no change)

- Back/bottom navigation, duplicate backs, early red errors,
  autofocus/focus-steal, dead toggles: covered by the parallel
  screen/field audit in this same tree; re-scanned, no regressions.
- Emoji in UI: only chat reactions and legacy-message prefix
  parsing (content, not icons). Buttons: 877/877 web buttons
  carry an explicit `type`. Numeric fields carry numeric
  keyboards/inputModes. Dialect: no Egyptian/Gulf marker words
  hard-coded outside the dialect layer.
- Profile menu is already grouped (نشاطي / البيع والمكافآت /
  التنبيهات والثقة…) in this tree — the earlier flat-list item
  is closed.

## Remaining — needs owner decision or visual approval

1. **Small-type density**: web `text-xs` (12px) appears 1095×
   vs `text-base` 80×; mobile `fontSize: 12` 405× vs 16px 144×.
   The floor is now 12px everywhere, but much of that 12px is
   body copy, not captions. Raising body copy to 14px across
   cards/badges changes density on every screen — owner should
   approve the density on a real device before a blanket bump.
2. **`city_id` columns**: entities and register still store the
   city as a canonical name string (what the APIs accept today).
   Storing the location node id needs a migration + backfill of
   legacy names — backend/owner scheduling, not a UI change.
3. **Junk-drawer hubs** (ReauditGaps, Novel2/3Bits): dozens of
   unrelated tools stacked as cards with terse labels. Labels
   are now honest, but splitting them into proper screens (or
   retiring some) is a content-architecture decision for the owner.
4. **Mobile date fields typed as YYYY-MM-DD** (rental request
   AdjacentBitsMobile, licence expiry TrustSweepScreens, car
   document expiry MyCarsScreen): format is hinted and validated,
   and `@react-native-community/datetimepicker` is already a
   dependency (used in taxonomy/posting) — converting these
   three to native pickers is the next slice, not done here.
5. **Market-report deep link**: a preset city slug is honoured
   for the report but the form's city field shows empty until
   the user picks (no slug→name resolution in the form yet).
6. Live search filters apply per keystroke behind the drawer
   (from the parallel audit; behaviour change to confirm).
7. No device/visual proof for any of the above; premium balance
   (crowding vs empty space) was judged from layout code only.

## Tests

- New: web `designUxContentAudit20270101.test.js` (9 tests),
  mobile `test_design_ux_content_audit_20270101.cjs`.
- Web full suite: 128/129 suites, 1051/1052 tests. The one
  failure is environmental: the borrowed `node_modules` used
  for the run predates `@dnd-kit/sortable`
  (`motionNumberDnd20261231.test.js` cannot resolve it) —
  unrelated to this slice; re-run on a fresh install to confirm.
- Mobile contracts: 62/62 pass (owner E2E gate red as expected,
  excluded by the runner).
- Guards: touch targets 0, design consistency 0, design tokens
  0, a11y labels 0, i18n guard pass. ESLint clean on hand-edited
  web files (0 errors).
