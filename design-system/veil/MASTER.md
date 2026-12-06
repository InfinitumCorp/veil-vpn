# VEIL — Design System (Master)

Source of truth for the VEIL VPN app, browser start page and marketing site.
Brand lineage: **Infinitum Corporation** (infinitumcorporation.ai) — corporate stylesheet
`/assets/one-page.css`, wordmark `/brand/horizontal-white-bg.png` (188×28, black on white).

Figma: import `tokens.json` (W3C DTCG format, e.g. via the "Design Tokens" plugin).
This file mirrors what the shipped CSS uses; the CSS is authoritative if they drift.

## 1. Principles

1. **Corporate blue is the only color.** Everything else is ink on paper. Blue marks *state and
   intent* (what you pressed, where you are, that you're protected) — never decoration.
2. **Hairlines over shadows.** Structure comes from 1px `#d6dce1` rules; the only shadow in the
   system is the apps dropdown (`0 8px 28px rgba(17,24,32,.12)`).
3. **Flat, square, quiet.** Radius is 0 on every control; only switches (pill), dots and the
   dropdown round. Weight 400 everywhere except nothing — even headlines are regular weight,
   carried by tight tracking instead.
4. **One typeface.** Helvetica Neue from display to labels. Hierarchy = size + letter-spacing +
   muted-vs-ink, never boldness or family changes.
5. **Status has exactly three hues:** connected `#0f8a6a`, warning/error `#b42318`,
   everything else neutral or blue.

## 2. Color tokens

| Token | Hex | Used for |
|---|---|---|
| `paper` | `#ffffff` | Backgrounds |
| `ink` | `#111820` | Body text |
| `ink-display` | `#000000` | h1/h2 only |
| `muted` | `#52606b` | Labels, secondary text |
| `grey` | `#777777` | Fine print |
| `line` | `#d6dce1` | All hairline rules/borders |
| `accent` | **`#2454dd`** | Primary buttons, focus rings, active tab/nav underline, switch-checked, meter/load fill, legend lead, KPI accents, `.code` |
| `ok` | `#0f8a6a` | "Protected" dot, power-on button |
| `warn` | `#b42318` | Errors, unsafe-network dot |
| chart scale | `#2454dd #49545e #8fa0ad #c3ccd3 #111820` | Revenue split segments, legend swatches |

Contrast: accent-on-paper 5.9:1 ✓ · paper-on-accent ✓ · muted-on-paper 7.0:1 ✓.

## 3. Typography

Family: `"Helvetica Neue", Helvetica, Arial, sans-serif` — no webfont, no second face.

| Role | Spec |
|---|---|
| Display H1 | 400 / clamp(40→84px) / −0.055em / line-height 1 / second line in `--accent` |
| Display H2 | 400 / clamp(30→52px) / −0.045em / 1.05 |
| Body | 400 / 16px / 1.55 |
| Label/fine | 400 / 13px / `muted` |
| KPI numerals | 400 / clamp(20→26px) / −0.02em |
| Table/body-small | 400 / 13–14px |

Anti-pattern: no ALL-CAPS eyebrows, no mixed-weight headlines, no second font for data.

## 4. Components

| Component | Spec |
|---|---|
| Primary button | Solid `accent`, white text, 12px/16px padding, square. Hover: brightness(1.12). Disabled: 30% opacity. |
| Ghost button | Transparent, 1px `#111820` border, square. Hover: border+text turn `accent`. |
| Tabs / bottom nav | 13px `muted`; current item `ink` (app top) or `accent` (mobile bottom nav); 2px `accent` underline slides in. |
| Switch | 40×22 pill; checked track `accent`, knob white, 3px inset. Focus ring 2px offset 2. |
| Meter / load bar | 2px track `line`; fill `accent`. |
| Status dots | 8px circle: `ok` protected · `warn` error · `line` off/shield-off. |
| Hairline sections | Sections separate with 1px `line` top rules; stats/KPI grids use vertical hairlines between cells. |
| Toast | Fixed bottom-center, `ink` background, paper text. |
| Ad gate panel | Full-screen `paper` takeover; 1px-ruled ad row; primary button full width. |

## 5. Layout

- App shell: sticky top bar (`14px max(5vw, calc((100vw−1040px)/2+5vw))`), max-width 1040 center column.
- Breakpoints: ≤900px two-column stat grids; ≤720px tabs collapse into a fixed bottom nav with safe-area padding; extension build forces 400×600 with its own compact scales.
- Site: 52px topbar, single centered column `min(620px, 100% − 32px)`, footer hairline.
- Motion: one 2px underline slide (.15–.25s), meter fill .6s; everything honors `prefers-reduced-motion`.

## 6. Assets

| Asset | File |
|---|---|
| Corporate horizontal logo | brand-assets/horizontal-white-bg.png (188×28) |
| Corporate icon | brand-assets/icon-white-bg.png (64×64) |
| Social card reference | brand-assets/og-card.png |

Wordmark in-product stays text ("VEIL" + superscript ™/®), 20px/500 — matching the corporate
site's typographic wordmark treatment rather than embedding the PNG.
