# Add a Page or Panel

New user-facing features should keep **TUI + Desktop parity** where hardware allows, and follow the visual identity rules in [CONTRIBUTING.md](../../CONTRIBUTING.md) (cut corners, theme CSS tokens, semantic thermal colors, and **no status-badge filler** or generic rounded cards).

## 1. Desktop Renderer (`desktop/renderer/`)

1. **Markup in `desktop/renderer/index.html`**:
   - For a **modal / view**, add a `<div id="<feature>-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="<feature>-title">` and a trigger button in `#topbar` (or inside an existing panel).
   - For a **dashboard block**, add an `<article class="block" id="<feature>-block" data-block="<feature>">` inside `<main>` with the standard state overlays (`.skeleton-overlay`, `.widget-empty-msg`, `.widget-error-chip`) so `widget-states.js` and `dashboard.js` handle all six widget states cleanly.
   - Annotate every visible string and attribute with `data-i18n="..."` and `data-i18n-attr="title:...,aria-label:..."`.
2. **Styles in `desktop/renderer/styles/`**:
   - Create `desktop/renderer/styles/<feature>.css` using existing theme CSS variables (`--accent`, `--panel`, `--hair`, semantic thermal colors) and link it in `<head>` of `desktop/renderer/index.html`.
3. **Feature script in `desktop/renderer/<feature>.js`**:
   - Keep feature logic in its own module and load it in `desktop/renderer/index.html` after `i18n.js` (and after `app.js` if it registers UI listeners or uses helpers).
   - Subscribe locally via `window.rog.onStats(...)` when reacting to live ticks instead of modifying the central `update()` function in `desktop/renderer/app.js`.
   - Use `modal-focus.js` patterns so focus enters opened dialogs, traps `Tab`, and returns to the opener on close.
4. **Translations (`i18n.js` / feature module)**:
   - Call `window.i18n.register({ '<ns>.<key>': { en: '...', es: '...', fr: '...', it: '...', pt: '...', zh: '...', ja: '...', ko: '...' } })` inside your script. Both `en` and `es` are mandatory; see [docs/TRANSLATING.md](../TRANSLATING.md).
5. **Data & IPC parity (if new data is needed)**:
   - If adding a field to the Python JSON snapshot, keep it additive or follow the breaking-change procedure in [CONTRIBUTING.md](../../CONTRIBUTING.md#changing-the-snapshot-contract-test) (`tests/test_contract.py` and `desktop/test/contract.test.js`).
   - If adding a new IPC channel, implement it across `desktop/main.js`, `desktop/preload.js`, `desktop/renderer/tauri-bridge.js`, and `desktop/src-tauri/` so `desktop/test/tauri-bridge.test.js` stays green.
   - Add unit tests for pure logic under `desktop/test/*.test.js`.

## 2. Terminal UI (`src/rog_monitor/`)

1. **Keybinding & state (`src/rog_monitor/app.py`)**:
   - Add the view key to `BOUND_KEYS`, handle toggling/navigation in `handle_key`, and pass the view state into `ui.build(...)`.
   - Keep heavy or multi-screen views in a dedicated module (following `src/rog_monitor/tui_disk.py`, `tui_procs.py`, `tui_settings.py`).
2. **Rendering (`src/rog_monitor/ui.py`)**:
   - Render with `rich` panels/tables using `ui.THEMES` (`rog`, `ice`, `matrix`), include a clear exit/back hint (`Esc` / `Space` / right-click), and display `N/A` when sensors are unavailable.
3. **Translations (`src/rog_monitor/i18n.py`) & tests (`tests/`)**:
   - Add TUI strings in `src/rog_monitor/i18n.py` and add unit/render tests under `tests/`.

## 3. Validate Before Committing

```bash
node --check desktop/renderer/*.js
node scripts/validate-i18n.mjs
node --test --experimental-test-coverage --test-coverage-lines=90 desktop/test/*.test.js
PYTHONPATH=src python3 -m unittest discover -s tests
```
