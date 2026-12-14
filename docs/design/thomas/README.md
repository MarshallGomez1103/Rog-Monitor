# Thomas Design System

The Thomas Design System is the visual language of the `thomas` theme in the ROG Monitor
desktop app. It is one of 13 selectable themes. It is the default when no theme has been
saved yet, and it does not replace or change any other theme (Neon Nights, Glacier, Magma
and the rest keep their own palettes and effects).

This page describes what the code does today. Values come from
[`desktop/renderer/style.css`](../../../desktop/renderer/style.css),
[`desktop/renderer/styles/thomas.css`](../../../desktop/renderer/styles/thomas.css),
[`desktop/renderer/styles/tokens.css`](../../../desktop/renderer/styles/tokens.css) and
[`desktop/renderer/app.js`](../../../desktop/renderer/app.js). Where the shared component
layer still breaks a Thomas rule, the item is listed under [Known gaps](#known-gaps) instead
of being described as done.

| File | Contents |
|---|---|
| `README.md` | This document |
| [`tokens.css`](tokens.css) | The Thomas token values as a reference file. The app does not import it. |
| `img/` | Screenshots of the theme in the app |

![Thomas theme, dark mode, dashboard on a machine without ASUS sensors](img/thomas-dark-dashboard.png)

## Principles

Every Thomas screen follows these rules. Where the code does not yet, see
[Known gaps](#known-gaps).

1. **Instrument, not poster.** Dense, calm and readable at a glance. Hairline borders,
   flat surfaces, no decoration that does not carry data.
2. **Square shapes.** Square or near-square corners only (`--radius: 2px`). No curves,
   circles, ellipses, pills, gradients, glow or blobs.
3. **One accent.** Neutral graphite for everything; one accent (`--accent`, a cool teal
   "signal") for selection, the active control and the sorted column.
4. **Two alert colors.** Red (`--crit`) for critical, amber (`--hot`) for warning. No other
   color may signal an event or alert.
5. **Monospace, tabular numbers.** Values use the monospace stack (`--mono`) so digits keep
   a fixed width while they update.
6. **Short lists.** Lists show 10 rows and a "Show 10 more" button.
7. **Process lists can be filtered and sorted** by CPU and RAM.

## What makes it not look AI-made

| Avoided | What the Thomas theme does |
|---|---|
| Neon glow around text and borders | Thomas defines no `--neon-*` tokens and sets `--glow: transparent`; `styles/thomas.css` removes every `text-shadow` (except the game overlay's outline) and every colored `box-shadow` glow and `drop-shadow`. Selection and focus keep solid 1–2px rings. |
| Radial accent glow and textures in the background | The body background is the flat `--bg`: no radial accent glow, no diagonal texture. |
| Breathing or pulsing card overlays | Other themes animate a `.block::after` overlay; Thomas gives it no background, so cards do not animate. Critical values are solid red; they do not pulse. |
| Gradients | None: the top bar ends in a 1px `--hair` line, the card title hairline is solid, the cut corner is edged with a solid `--hair` line and the active segmented option has no light sweep. |
| Round status dots | `.lamp`, `.dot`, `.periph-dot`, benchmark event dots, roadmap markers and the other small markers are squares (1px radius). |
| Circle icons and emoji | Every "no data" icon is a dashed square (U+2B1A) instead of a dotted circle or an emoji. The language button shows the language code (`EN`, `ES`...) and the warning toast and "backend down" badge show `!`. |
| Soft, large radii | One radius, `--radius: 2px`, also on inputs, badges and the power-source badge (no pills). Cards, buttons and modals use a 45° cut corner (`clip-path`) instead of rounding. |
| Saturated, tinted surfaces | Cool greys for surfaces and text; the accent appears only on interactive state. |
| Trendy web fonts | No fonts are bundled; the stacks fall back to installed system fonts. |

## Color tokens

Only these eight palette variables change between themes. Hex values are copied from the
`html[data-mode][data-theme="thomas"]` blocks in `style.css`.

| Token | Dark | Light | Used for |
|---|---|---|---|
| `--bg` | `#0e1011` | `#eff1f2` | Window canvas, modal cards |
| `--panel` | `#141719` | `#ffffff` | Cards, top bar, theme cards |
| `--chip` | `#212629` | `#eff1f2` | Buttons, segmented controls, inputs |
| `--hair` | `#30373b` | `#a7aeb3` | 1 px borders and table rules |
| `--ink` | `#e7e9ea` | `#14181b` | Primary text and values |
| `--dim` | `#a9b0b5` | `#49525a` | Labels, units, secondary text |
| `--accent` | `#4fb8c6` | `#136e7b` | Selection, active control, sorted column |
| `--accent2` | `#86d3dd` | `#0c5560` | Keyboard focus ring (`--focus-ring`) |

`--glow` is `transparent` in both modes.

Alert and state colors. The other themes share `--crit` `#e23b3b`, `--hot` `#e8833a`,
`--cold`, `--okstate` (`:root` in `style.css`), the yellow `--state-warn` `#ffcc33`
(`styles/tokens.css`) and the `--lvl-*` big-number colors. Thomas overrides all of them in its
own palette blocks, so it has exactly one red, one amber and nothing else:

| Token | Dark | Light | Meaning |
|---|---|---|---|
| `--crit`, `--lvl-crit` | `#f25555` | `#c42020` | Critical (red) |
| `--hot`, `--state-warn`, `--lvl-hot` | `#e5a12e` | `#8f5c00` | Warning (amber), one tone |
| `--okstate`, `--cold`, `--lvl-ok`, `--lvl-cold` | `#e7e9ea` | `#14181b` | Normal and cold: plain `--ink` |
| `--hair-strong` | `#5f6970` | `#80888e` | Dashed edges that must reach 3:1 ("Show 10 more") |

Warning and critical text reach 4.5:1 on `--panel` in both modes (see
[Accessibility](#accessibility)). The event list (`#events`) uses exactly these two: `li.warn`
is `--hot`, `li.crit` is `--crit`, informational entries use `--dim`. Benchmark detail events
follow the same rule (ok and info neutral, warning amber, critical red), the dark card border
takes no green or blue tint, and P/E core bars are ink and `--dim`.

## Typography

| Role | Font | Size / weight | Source |
|---|---|---|---|
| Body | `--sans`: Inter, Noto Sans, Segoe UI, system-ui | 15px | `body` |
| Card title | `--sans`, uppercase, 2px tracking, `--dim` | 12.5px / 600 | `.block h2` |
| Card number plate | `--mono`, `--accent` | 11px / 700 | `.block h2 i` |
| Stat label | `--sans`, uppercase, 1px tracking, `--dim` | 11px | `.statgrid label` |
| Stat value | `--mono` | 16px / 600 | `.statgrid b` |
| Large reading | `--mono` | 52px / 700 (44px in windows up to 1440px wide or 820px tall) | `.bignum` |
| Table header | `--sans`, uppercase, `--dim` | 11px / 600 (10.5px in other themes) | `.proc-table th` |
| Table cell | `--mono`, `--ink`; PID in `--dim` at 12px | 13.5px | `.proc-table td` |
| Event time | `--mono`, `--dim` | 12px | `#events li time` |

`--mono` is JetBrains Mono, Fira Code, Cascadia Mono, monospace. `b` and `.num` also set
`font-variant-numeric: tabular-nums`, so numbers in a proportional font keep fixed-width
digits. The semantic type scale in `styles/tokens.css` is 11 / 12 / 13 / 15 / 18px
(`--font-size-xs` to `--font-size-lg`). In Thomas, `styles/thomas.css` raises the text the
shared layer draws below 11px (table headers, event key badges, core tiles, benchmark and
power labels...) to 11px; the exceptions are under [Known gaps](#known-gaps).

## Spacing and grid

- Spacing scale (`styles/tokens.css`): `--space-1` to `--space-6` = 4, 8, 12, 16, 24, 32px.
- Page: 16px gap between cards, 16px × 22px page padding; 12px × 16px in windows up to
  1440px wide or 820px tall.
- Cards: 16px × 18px padding (12px × 14px in small windows).
- Dashboard grid: `layout-pack.js` fits as many equal tracks as the window allows
  (minimum 360px each, at most 6, 16px gap). History and Processes may span two tracks.
  Without JavaScript the fallback is two columns (`minmax(300px, 380px) 1fr`), one column
  below 900px.
- Stat grids: `repeat(auto-fit, minmax(96px, 1fr))`.

## Components

All components are shared by every theme; Thomas changes their colors through the tokens
above, and `styles/thomas.css` (loaded last, every selector starting with
`html[data-theme="thomas"]`) removes glow, gradients, pulsing and round shapes from them.

**Cards** (`.block`). `--panel` background, 1px `--hair` border, `--radius`, top-right
corner cut at 45° (17px) and edged with a 1px `--hair` line. Title row: number plate,
uppercase title, optional `<small>` subtitle in `--dim`, then a solid hairline. In the packed dashboard the leftover height of each
track is shared among its cards so the track bottoms line up.

**Tables** (`.proc-table`, shared by the dashboard Processes card, the "All processes" modal
and the RAM modal). Right-aligned numeric columns, dashed `--hair` row rules, monospace
cells. Clicking a header sorts by that column and toggles direction; the sorted header is
`--accent` with a ▼/▲ marker and `aria-sort`. Default sort is CPU descending in Processes
and "All processes", RAM descending in the RAM modal. Clicking a row opens the
close-process action for it.

**Paged lists** (`paged-list.js`, `window.RogPagedList`). The event list, the dashboard
Processes card and "All processes" render 10 rows and a full-width `.list-more` button ("Show 10 more", i18n key
`list.more`) with a "shown of total" tooltip (`list.more_title`). The limit survives the
live refresh and resets to 10 when the filter, sort or view changes. The button is
dashed `--hair-strong` (3:1 on `--panel` and `--bg`), `--dim` text, and takes `--accent`
on hover and focus.

**Process filter and sort.** "All processes" has a text filter (name or PID) and sortable
PID, name, % CPU, cores and RAM columns. The dashboard Processes card has the same sortable
headers (default % CPU descending) and shows 10 rows with "Show 10 more" (up to the 25 the
backend sends; "All processes" has the full list). Changing the sort goes back to 10 rows.

**Event filters** (`.event-chip`). Toggle chips by source (CPU, GPU, fan, disk, RAM, power,
system) and severity (info, warning, critical), saved between sessions. Active chips use
`--accent` text and border.

**Buttons** (`.ghost`). `--chip` background, 1px border mixing `--accent` into `--hair`,
12.5px / 600 text, cut bottom-right corner (7px). Segmented controls (`.segment`) mark the
active option with an `--accent` background and `--bg` text. On hover and focus the border
turns `--accent`; there is no glow.

**Modals** (`.modal`, `.modal-card`). Fixed backdrop `rgba(0,0,0,.45)`; card on `--bg`
with a `--hair` border, `--radius` and the cut corner; `aria-modal`, focus is kept inside
by `modal-focus.js`.

![Thomas theme, dark mode, a modal over the dashboard](img/thomas-dark-modal.png)

**Theme picker** (`.theme-card`). Two-column grid of cards with a color swatch, name and
description; the active card has an `--accent` border.

**Game overlay** (`overlay.html`, `styles/overlay-card.css`, `overlay-metrics.js`). The
overlay does not follow the app theme. It has its own fixed palette: 85 % black panel,
white values, `#d0d0d0` units, square corners and monospace numbers, in three skins
(`mango`, `plain`, `compact`) and four sizes (S, M, L, XL). See
[Known gaps](#known-gaps) for its colors.

## Accessibility

- Contrast is checked by
  [`scripts/contrast-check.mjs`](../../../scripts/contrast-check.mjs), which parses the
  palettes straight from `style.css` (and the default warning tone from `styles/tokens.css`).
  Result on this tree: **416/416 pairs pass** across 13 themes × 2 modes, **42/42** overlay
  text pairs pass, and **12/12** Thomas alert checks pass. The alert text colors (`--hot`,
  `--crit`, `--state-warn`) on `--panel` are checked for every theme and mode but only fail
  the script for Thomas; for the other themes they are printed as information (their colors
  are unchanged, and many are below 4.5:1).
- Thomas results (text pairs need 4.5:1; focus ring and dashed edges 3:1; large numbers 3:1):
- Thomas results (text pairs need 4.5:1; focus ring 3:1; large numbers 3:1):

  | Pair | Dark | Light |
  |---|---|---|
  | `--ink` on `--panel` | 14.78 | 17.85 |
  | `--dim` on `--panel` | 8.20 | 7.96 |
  | `--dim` on `--chip` | 6.96 | 7.03 |
  | `--accent` on `--panel` | 7.72 | 5.93 |
  | `--bg` on `--accent` (active segment) | 8.18 | 5.23 |
  | Focus ring (`--accent2`) on `--bg` | 11.24 | 7.46 |
  | `--hot` / `--state-warn` (warning text) on `--panel` | 8.12 | 5.68 |
  | `--crit` (critical text) on `--panel` | 5.32 | 5.87 |
  | `--hair-strong` (dashed edge) on `--panel` | 3.21 | 3.60 |
  | `--hair-strong` (dashed edge) on `--bg` | 3.40 | 3.18 |

  Light Thomas is the worst case of all themes for "bg on accent" (5.23).
- Keyboard focus: `styles/a11y.css` draws a 2px `--focus-ring` outline inside every
  `:focus-visible` element.
- `prefers-reduced-motion: reduce` shortens all animations and transitions to 0.01ms.

## Switching themes

Open **Configuration** in the top bar. Under **Appearance**, choose the mode (Light, Dark,
System) and click a theme card. The choice applies at once, is stored in `localStorage`
(`theme`, `mode`) and in the app settings. With nothing stored the app starts in Thomas,
dark mode. Every other theme stays available in the same grid.

## Adding a theme

1. **Palette** – in `desktop/renderer/style.css`, add
   `html[data-mode="dark"][data-theme="<id>"]` and
   `html[data-mode="light"][data-theme="<id>"]` blocks with `--bg`, `--panel`, `--hair`,
   `--accent`, `--accent2`, `--chip` and, if needed, `--ink`, `--dim`, `--glow`. Use plain
   6-digit hex values (the contrast script reads only hex). The id must match `[a-z-]+`.
2. **Picker entry** – add `[id, name, description, [dark bg, dark accent], [light bg, light
   accent]]` to the `THEMES` array in `desktop/renderer/app.js`. The name and description
   there are the English fallback.
3. **Strings** – add `theme.<id>.name` and `theme.<id>.desc` to the theme picker section of
   the `window.i18n.register({...})` block in `app.js`, in all 8 languages: es, en, fr, it,
   pt, zh, ja, ko.
4. **Optional effects** – per-theme glow tokens and card animation live in
   `desktop/renderer/styles/neon.css`. Leave them out for a flat theme, as Thomas does.
5. **Check** – run `node scripts/contrast-check.mjs` (exit code 1 if any text pair is below
   4.5:1) and `node scripts/validate-i18n.mjs`.

## Known gaps

`styles/thomas.css` and the Thomas palette blocks close the glow, gradient, round-shape,
status-color, alert-contrast and list gaps of the shared component layer. What the Thomas
theme still shows, checked against the CSS and in Electron (computed styles and
screenshots, dark and light):

**Left alone on purpose**
- Fan views keep their own look: the accent glow on the fan curve line (`.fan-curve-line`
  `drop-shadow`) and on the active fan profile tab (`.fan-ptab.active`), the accent pulse of
  the save button (`#fan-save.pulse`), the 6–8px radii of the fan curve tooltip and the
  "unsaved curve" banner, and labels under 11px in the fan panel (`.fan-active-indicator`,
  `.fan-curve-head span`, `.fan-curve-metrics b`, `.fan-cap-per-fan label span`).
- Game overlay: row labels keep one hue per component (CPU blue, GPU green, RAM pink, VRAM
  violet, FPS yellow, fan cyan) and values use three levels: yellow `#f1c21b`, orange
  `#ff832b`, red `#ff6b6b`. The overlay card keeps its black text outline.
- The display test in Diagnostics draws a color gradient on purpose (it is a screen test).

**Colors**
- History chart lines take their color from state tokens (`charts-catalog.js`): in Thomas
  the CPU and GPU temperature and CPU usage lines are now ink, but the GPU power and GPU usage
  lines are amber (`--hot`) and the CPU power and RAM lines use `--accent`. Game-session
  metric lines do the same (`game-session.js`: GPU temperature and GPU fan amber, watts and
  the compare run in `--accent`/`--accent2`). Series colors are picked in JavaScript, so a
  neutral chart palette for Thomas needs a code change.

**Round shapes**
- The roadmap's feature list uses round list bullets, and the stale-card badge is the clock
  glyph U+25F7.

**Text under 11px**
- Keyboard test legends in Diagnostics (`.diag-key`, 9.6px), kept small to fit the key grid.
  Inline font sizes set from JavaScript were not reviewed.

**Emoji and pictographs**
- These come from translated strings, so replacing them means changing the string in all 8
  languages for every theme: the Light/Dark/System buttons (☀ 🌙 🖥), the 🌡 in the event
  help and the alert settings labels (🌡 ⚡ 🌀), and the ⚙ and ⚠ in the fan help.
- The Configuration subtitle still says to change the language "with the 🌐 button", while
  the Thomas language button now shows the language code.

## Relation to the original proposal

An earlier written proposal (v0.1) described a separate `--tds-*` token namespace,
`.tds-*` components, a 12-column dashboard layout, sparkline rules and a green "ok" state.
None of that was adopted as written: the implementation reuses the app's existing variables
and components and only adds the `thomas` palette and a theme-scoped override sheet
(`styles/thomas.css`). The proposal's component CSS and preview pages are therefore not
included here; `tokens.css` in this folder follows the implementation.
