# VEIL — Design System (Master)

Source of truth for the VEIL VPN app, browser start page and marketing site.
Brand lineage: **Infinitum Corporation** (infinitumcorporation.ai) — corporate stylesheet
`/assets/one-page.css`, wordmark `/brand/horizontal-white-bg.png` (188×28, black on white).

Figma: import `tokens.json` (W3C DTCG format, e.g. via the "Design Tokens" plugin).
This file mirrors what the shipped CSS uses; the CSS is authoritative if they drift.

## 1. Principles

1. **Black, white, and grey only.** Accent is ink (`#111820`). No blue, purple, green, or red.
2. **Hairlines over shadows.** Structure comes from 1px `#d6dce1` rules. One soft shadow at most.
   The power control uses a solid 12px `#e9ecef` ring, not a glow.
3. **Rounded, quiet.** Radius sm 8, md 12, lg 16, xl 24, pill 999. Headlines stay weight 400,
   carried by tight tracking.
4. **Helvetica Neue, plus mono for labels.** Display and body are Helvetica Neue. Eyebrows,
   table heads, and stat labels are 11px mono, uppercase, `+0.08em`, muted.
5. **Status is weight, border, and fill.** Connected is ink on `#f4f6f8` with a line ring.
   Warning is muted on `#e9ecef`. Error is black at weight 700 on `#d6dce1`. The word carries
   the meaning.

## 2. Color tokens

| Token | Hex | Used for |
|---|---|---|
| `paper` | `#ffffff` | Cards, header, controls |
| `canvas` / `subtle` | `#f4f6f8` | App background, quiet fills |
| `ink` | `#111820` | Body text and accent |
| `ink-2` | `#232c36` | Secondary ink |
| `ink-display` | `#000000` | h1/h2 only |
| `muted` | `#52606b` | Labels, secondary text |
| `grey` | `#777777` | Fine print |
| `line` | `#d6dce1` | Hairline rules |
| `hairline` | `#ebeff2` | Dividers inside cards |
| `accent` | **`#111820`** | Same as ink. Primary buttons, focus, active pill, switch, meter |
| `accent-soft` | `#e9ecef` | Active tab, flag chip, power halo |
| `ok` / `ok-soft` | `#111820` / `#f4f6f8` | Protected. No green |
| `warn` / `warn-soft` | `#52606b` / `#e9ecef` | Warning. No amber |
| `fail` / `fail-soft` | `#000000` / `#d6dce1` | Error, weight 700. No red |
| chart scale | `#111820 #232c36 #52606b #8fa0ad #c3ccd3` | Revenue split, all grey |

Dark mode: canvas `#0c0f12`, paper `#141a20`, ink and accent `#e7edf2`. Same rules.

Contrast: ink-on-paper passes. Paper-on-ink passes. Muted `#52606b` on paper is about 7:1.

## 3. Typography

Family: `"Helvetica Neue", Helvetica, Arial, sans-serif`. Labels use IBM Plex Mono, then ui-monospace. No webfont is loaded.

| Role | Spec |
|---|---|
| Display H1 | 400 / clamp(40→84px) / −0.055em / line-height 1. The second line uses `grey`. |
| Display H2 | 400 / clamp(30→52px) / −0.045em / 1.05 |
| Body | 400 / 16px / 1.55 |
| Label/eyebrow | 400 / 11px mono / uppercase / `+0.08em` / `muted` |
| KPI numerals | 400 / clamp(20→26px) / −0.02em |
| Table/body-small | 400 / 13–14px |

Labels and eyebrows are the only uppercase. Headlines stay weight 400. Mono is for labels and figures, not body copy.

## 4. Components

| Component | Spec |
|---|---|
| Primary button | Solid ink, white text, radius 12. Hover `#000`. Disabled: 30% opacity. |
| Secondary / ghost | White, 1px ink outline, radius 12. Hover fills `subtle`. |
| Power | 168px circle (140 on a phone), ink fill, 12px `accent-soft` ring. Connected is an ink outline on paper. Error is weight 700 on `fail-soft`. |
| Location | Pill with a round country-code chip. |
| Tabs | Pills, radius 999. Current item `accent-soft` and ink. Phone keeps the bottom nav; current item is ink. |
| Switch | 44×26 pill. Checked track ink, knob paper. Off track `line`. |
| Stats / KPIs | Radius 16 cards. Session, down, and up in a row; Today spans the row. |
| Server list | Radius 24 card, hairline rows, pill search. |
| Settings | Rows inside a radius 24 card. |
| Meter / load bar | Pill track `line`; fill ink. |
| Status dots | Filled ink when on. Hollow ring when off or unsafe. The label text carries the state. |
| Toast | Fixed bottom-center, ink background, paper text, radius 12. |
| Ad gate | Canvas takeover. Ad row is a radius 16 card. Primary button full width. |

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
