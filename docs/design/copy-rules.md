# v25 UI Copy, Chrome, Attribution, and i18n Rules

**Reader:** Contributors and reviewers writing or auditing desktop renderer and TUI changes.  
**Decision supported:** Whether a UI change complies with the v25 copy, top-bar chrome, attribution, and localization rules before merge.

---

## 1. No AI-Slop Status Pills or Filler Subtitles

Do not render colored status pills or vague reassurance subtitles. Show plain factual measurements instead, and add a single concise line of context **only** when it explains the underlying physics or data source.

### Banned filler labels and status pills

These strings (in English or Spanish, and equivalent filler phrasing) are banned as status pills or decorative subtitles:

| Banned (English) | Banned (Spanish) |
|---|---|
| `Normal` | `Normal` |
| `Connected` | `Conectado` / `Conectada` |
| `Under the curve` | `Bajo la curva` |
| `At limit` | `En el límite` |
| `Guardian active` | `Vigilante activo` |
| `Thermal: normal` | `Estado térmico: normal` / `Térmico: normal` |
| `SMART: healthy` | `SMART: sano` |
| `Following the beat` | `Sigue el ritmo` |
| `Charging` *(as a pill)* | `Cargando` *(as a pill)* |
| `Connected · not charging` | `Conectado · no carga` |
| `Disconnected` | `Desconectado` |

Colored pill badges for operational state are banned across v25 views.

### Preferred factual format

- **Plain metric readouts:** `80 %`, `3 800 rpm`, `On AC · limit 80 %`, `79 °C`.
- **One-line factual context (only where physics or source needs clarification):**
  - Fan bar limit marker: `"The mark shows your curve limit"` (explains what the vertical tick on the fan bar means).
  - Chip thermal limit: explain why the risk zone starts at a given temperature (e.g., CPU `TjMax` minus 15 °C margin, or GPU driver slowdown temperature) and note that the threshold is user-editable.
  - Hardware age source: state where each value comes from (e.g., boot logs for CPU/GPU system power-on hours, active measurement by Rog-Monitor for GPU time under load, SPD manufacture week for RAM, SMART counters for disks, and firmware caveat when battery cycle counts report `0`).

---

## 2. Version Placement and Top-Bar Chrome

- **Version placement:** Do **not** show the app version in the top bar or on Summary cards. Show the installed version **only** on the **System Info** (`info`) page and the **About** view.
- **Top-bar chrome (`desktop/renderer/v25-shell.js`):** Keep the top bar minimal with **only** these five items:
  1. Sidebar toggle (`#v25-sidebar-open-btn`, shown when the sidebar is collapsed)
  2. Brand wordmark (`Rog-Monitor`)
  3. Profile control (`Silent` / `Balanced` / `Performance`)
  4. Theme switcher (`#v25-theme-btn`: `Neon` / `Dark` / `Light`, see [ADR-0011](../adr/0011-v25-ui-tokens.md))
  5. Overflow menu (`#v25-more-btn` / `#v25-more-menu`)
- Do not add status pills, version strings, or GPU mode/percentage badges to the top bar.

---

## 3. Attribution and Credits Page

The **Credits** page (`cred` route in [`desktop/renderer/v25-shell.js`](../../desktop/renderer/v25-shell.js)) must:

- State clearly that the design borrows visual ideas from the credited projects while **the implementation is original**.
- Do not invent or display a public design-system name.
- Explicitly credit and link these four projects:
  - **Mission Center** — `https://missioncenter.io` (layout and design inspiration: per-component pages, flat-fill graphs, thumbnail sidebar list)
  - **Resources** — `https://github.com/nokyan/resources` (layout and design inspiration: collapsible sidebar, cards, typography)
  - **TMOG · Task Manager OG** — `https://tmog.org` (layout and design inspiration: full sidebar list, energy and thermal pages, theme structure)
  - **btop** — `https://github.com/aristocratos/btop` (pure-black Neon theme inspiration)

---

## 4. Eight-Language i18n Rule (ADR-0018)

Every user-facing string across HTML, desktop renderer JS, and Python TUI must go through the 8-language i18n catalog (`en`, `es`, `fr`, `it`, `pt`, `zh`, `ja`, `ko`):

- **HTML ([`desktop/renderer/index.html`](../../desktop/renderer/index.html)):** bind text and attributes with `data-i18n` and `data-i18n-attr`.
- **Renderer JS ([`desktop/renderer/i18n.js`](../../desktop/renderer/i18n.js) and feature modules):** define keys in `CORE` or register via `window.i18n.register(...)`, reading values with `window.t(...)`.
- **Python TUI ([`src/rog_monitor/i18n.py`](../../src/rog_monitor/i18n.py)):** store TUI strings in `STRINGS` across all 8 language catalogs.
- **Validation:** `node scripts/validate-i18n.mjs` must pass with zero missing base (`en`, `es`) or v25 keys (see [Translating guide](../TRANSLATING.md) for catalog conventions).

---

## 5. Pre-Merge Copy Verification Checklist

Run these checks before merging any UI or copy change:

- [ ] **No banned pills or filler labels:** confirm zero matches for the banned English/Spanish strings above and zero colored operational status pills in changed HTML/JS/TUI files.
- [ ] **Factual context only:** verify metric cards show plain values and at most one line of physics/source context where clarification is needed.
- [ ] **Version & top-bar chrome:** confirm the app version appears only on System Info and About, and the top bar contains only the sidebar toggle, `Rog-Monitor`, profile control, theme switcher, and overflow menu.
- [ ] **Credits page:** confirm Mission Center, Resources, TMOG · Task Manager OG, and btop are credited with their exact URLs and the original-implementation notice.
- [ ] **i18n catalog check:** run `node scripts/validate-i18n.mjs` and confirm exit code `0` with zero missing base (`en`/`es`) or v25 keys across all 8 languages.
- [ ] **Copy-rules automated test:** run `node --test desktop/test/v25-copy-rules.test.js`.
