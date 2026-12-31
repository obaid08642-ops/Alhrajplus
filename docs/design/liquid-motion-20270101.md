# Liquid motion — evaluation & implementation (2027-01-01)

Owner request: a transparent liquid-glass bottom bar plus suitable
motions from a 10-item list, judged for a fast classifieds
marketplace, Shaary's orange/lime identity, performance and
accessibility. No heavy libraries: web is CSS, mobile is the
Reanimated already in the bundle. Every motion respects
reduced-motion (web `prefers-reduced-motion`, mobile
`AccessibilityInfo`); the hold-to-confirm fill stays visible under
reduced motion because it is functional feedback, not decoration.

## Verdict per item

| # | Motion | Verdict | Where | Why |
|---|--------|---------|-------|-----|
| 0 | Liquid-glass bottom bar | ✅ Applied | Web `BottomNav` + `.shaary-bottom-bar`; mobile `FloatingTabBar` | Web: surface 82% + `blur(16px) saturate(1.45)`, bright top edge, solid fallback without `backdrop-filter` and under `prefers-reduced-transparency`/`prefers-contrast: more`. Mobile: 82%/86% alpha surface + top edge; **no true blur** — `expo-blur` is not a dependency and adding a native module was out of scope, alpha is kept high so labels stay readable over photos. |
| 1 | Toggle squash | ✅ Applied | Web `ToggleSwitch` + `Chip`; mobile `ToggleSwitch` + `Chip` (`PressableScale squash`) | Instant tactile feedback on settings/filter toggles; anisotropic scale is compositor-only. Wired into notification prefs (web+mobile) and the meetup checklist. |
| 2 | Hold to confirm | ✅ Applied, danger only | Account deletion (web `DeleteAccountPanel`, mobile `AccountSettingsScreen`) | ~900ms sustained press with visible fill; a tap does nothing. Deliberately NOT used for listing deletion (recoverable, already confirmed) or anything routine — friction must mean danger. Keyboard hold (Enter/Space) on web; hint text in all 6 languages. |
| 3 | Magnetic button | ❌ Rejected | — | Touch-first marketplace: targets that drift toward a cursor help nobody on a phone, cost pointer tracking on every surface, and make tap targets unpredictable. The lime add capsule already has press/spring feedback. |
| 4 | Tab pill glide | ✅ Applied | Web bottom bar + `Tabs`; mobile tab bar + `Tabs` | One measured pill springs between slots (RTL-safe via physical offsets/`onLayout`), so navigation state reads as movement, not repaint. |
| 5 | Skeleton handoff | ✅ Applied | Web `Skeleton` shimmer + `.shaary-content-handoff`; mobile `Skeleton` pulse (static under reduced motion) + `StaggerView` card entrance | Content-shaped placeholders resolve into real cards in place; removed a `<style>` tag per skeleton instance on web. |
| 6 | Button to progress | ✅ Applied | Shared `Button loading` (web+mobile), publish buttons (web+mobile), mobile chat image send | Indeterminate lime segment on the button's bottom edge while publishing/sending; `aria-busy`/`accessibilityState.busy`. Chat text send stays optimistic-instant — faking progress there would lie. |
| 7 | Origin-aware menu | ✅ Applied | Web search suggestions + notifications dropdown (`.shaary-origin-menu`); mobile option sheets grow from their bottom anchor | Menus grow out of their trigger edge so cause/effect stay linked; 220ms, transform/opacity only. |
| 8 | Search expand | ✅ Applied | Web `TopBar` (desktop field grows 620→760px on focus; mobile deepens ring only, no layout shift); mobile `SearchScreen` (filter button collapses, field takes full width) | Search is the marketplace's primary action; expansion signals focus without moving anything under the finger. |
| 9 | Velocity tilt | ❌ Rejected | — | Tilting cards with scroll velocity fights reading prices/titles, costs per-frame work on listing grids, and is a vestibular-motion risk. Cards already have press scale + entrance stagger. |
| 10 | Liquid heart | ✅ Applied | Listing-card favourite (web+mobile) | Squash-stretch pop + soft ring on favouriting only; unfavouriting and initial mount stay quiet. Coral `--notify` fill, identity-consistent. |

## Identity & accessibility rules kept

- Orange = active/primary, lime = add action + progress segment,
  coral = favourite/notify. No new colours, no gradients.
- Glass never sits under small text at low alpha: 82%+ surface,
  inactive labels keep `--nav-inactive-fg`, active keeps the darker
  orange `--nav-active`; solid fallback for reduced transparency.
- All targets stay ≥44px; switches keep `role="switch"` +
  checked state; tabs keep `aria-selected`/`accessibilityState`.
- Transform/opacity only on web; Reanimated shared values on
  mobile. No new dependencies on either platform.

## Size scale raise (owner directive, same day)

Bigger type/icons/buttons on every screen, balanced premium, no
crowding, identity unchanged:

- Type: label 11→12, small 13→14, body 15→16, h2 19→20, h1 24→26.
  Web flows through CSS tokens + the Tailwind `fontSize` rebound
  (~2.2k `text-xs/sm/base` sites) + arbitrary `text-[Npx]` codemod;
  mobile through `theme.typeScale` + a `fontSize` codemod (+1 up to
  20, 24→26) across screens/components.
- Icons: sm 16→18, md 20→22, lg 24→26, xl 28→30; mobile icon
  `size={}` codemod +2 up to 24; web primitive/nav/card icons up a
  step.
- Touch/buttons: floor 44→48 (web coarse-pointer rule now actually
  beats `min-h-11` utilities; mobile `TOUCH_MIN` 48 + `minHeight`
  codemod); shared Button sm/md/lg 48/52/56 both platforms; chips
  and tabs 48; fields 56.
- Glass bottom bar reviewed at the new sizes: height 68→72, tab
  icon 20→22, label 11→12, pill 52→56 tall, badge 20→22, lime
  capsule 52×76→56×80 still protruding 24px (bottom offset stays
  16), spacer widened to match. Alpha/blur/contrast rules unchanged.

## Honest limits

- Mobile glass has **no backdrop blur** (no `expo-blur` in the
  bundle): it is translucent, not frosted. Adding `expo-blur`
  later is a one-component change in `FloatingTabBar`.
- Pill positions are measured (`offsetLeft`/`onLayout`); exact
  pixel alignment in RTL and on real devices is not device-proven
  yet — needs Ahmed's phone check.
- Hold-to-confirm replaces the tap on the final account-deletion
  request only; the existing proof fields, checkbox and confirm
  dialog (web) / feedback dialog (mobile) still run after the hold.
