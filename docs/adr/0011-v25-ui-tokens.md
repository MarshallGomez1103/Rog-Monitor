# ADR-0011: v25 UI tokens and three-theme palette

- Status: accepted
- Applies to: `desktop/renderer/styles/adw.css`, `desktop/renderer/style.css`, `desktop/renderer/styles/neon.css`, `scripts/contrast-check.mjs`, `desktop/test/v25-theme-contrast.test.js`

## Context

In v24, desktop theming spanned 12 palettes (`magma`, `nebula`, `oceano`, `glaciar`, `reactor`, `grafito`, `neon`, `atardecer`, `neon-nights`, `cyberpunk`, `aurora`, `alba`) across `dark` and `light` modes:

- `desktop/renderer/style.css` defined 24 `html[data-mode][data-theme]` palette blocks alongside a `:root` semantic temperature set.
- `desktop/renderer/styles/neon.css` duplicated those 24 blocks with hardcoded hex shadow strings (`--neon-glow`, `--neon-glow-soft`, `--neon-box`, `--neon-line`), plus per-theme `.block::after` rules and animations.

Duplicating hex values across 24 theme-mode blocks expanded both the CSS maintenance surface and the WCAG contrast matrix checked by `scripts/contrast-check.mjs`. In addition, baseline checks in `desktop/test/v25-theme-contrast.test.js` identified four light-palette tokens from the initial v25 palette draft that fell below WCAG AA (`4.5:1` for normal text) on `#ffffff` (`--card`) or `#fafafb` (`--bg`): `--acc` (`#3584e4`, `3.77:1` on `#ffffff`), `--warn` (`#9c6e03`), `--ok` (`#1b8553`), and `--tmp` (`#c88800`, `3.01:1` on `#ffffff` and `~2.89:1` on `#fafafb`).

## Decision

Standardize the v25 desktop UI on a single token stylesheet (`desktop/renderer/styles/adw.css`) with three themes, unified per-resource colors, and verified light-mode contrast:

1. **Single token stylesheet and three themes**:
   - Define all theme custom properties in `desktop/renderer/styles/adw.css` for three themes: `neon` (pure-black `#000000` background, set as the default theme), `dark`, and `light`.
2. **Surface, text, and semantic tokens**:
   - Every theme defines the shared surface, chrome, text, interaction, and semantic tokens: `--bg`, `--side`, `--view`, `--card`, `--head`, `--fg`, `--dim`, `--line`, `--grid`, `--hov`, `--selb`, `--acc`, `--accfg`, `--btn`, `--shadow`, `--warn`, `--bad`, `--ok`, and `--glow`.
3. **Per-resource stroke and flat-fill tokens**:
   - Every theme defines eight paired resource stroke and flat-fill tokens for charts, bars, and metric readouts: `--cpu` / `--cpuf`, `--mem` / `--memf`, `--gpu` / `--gpuf`, `--disk` / `--diskf`, `--net` / `--netf`, `--fan` / `--fanf`, `--bat` / `--batf`, and `--tmp` / `--tmpf`.
4. **Light theme WCAG AA contrast adjustments**:
   - Adjust the light theme tokens to `--acc: #1c71d8`, `--tmp: #946700`, `--warn: #946700`, and `--ok: #177d4d` so every text and semantic token clears `>= 4.5:1` contrast against both `#ffffff` (`--card`) and `#fafafb` (`--bg`), and white accent text (`--accfg: #ffffff`) clears `>= 4.5:1` on `--acc`.
5. **Preservation and re-entry constraint for legacy v24 themes**:
   - Preserve the legacy 12-theme × 2-mode palette blocks on branch `archive/themes-v24` before removing them from `desktop/renderer/style.css`.
   - Re-adding any retired v24 theme is permitted only as token overrides conforming to `desktop/renderer/styles/adw.css`, never as separate per-theme CSS rule sheets or duplicated glow stylesheets.

## Consequences

- **Reduced theme surface**: Consolidating from 24 palette blocks to 3 token-driven themes eliminates duplicated hex glow definitions and keeps component stylesheets theme-agnostic.
- **Guaranteed light-mode legibility**: Text, interactive accent buttons, thermal values, and semantic status indicators meet WCAG AA (`>= 4.5:1`) on both `#ffffff` and `#fafafb` surfaces.
- **Reversible archive**: Legacy v24 palettes remain recoverable from `archive/themes-v24` without blocking future token-only theme additions.

## Verification

- `scripts/contrast-check.mjs` and `desktop/test/v25-theme-contrast.test.js` parse `desktop/renderer/styles/adw.css` directly rather than duplicating palette tables, ensuring contrast checks stay coupled to the live token source.
- Run `node scripts/check-docs.mjs` to verify markdown documentation rules, absence of private paths, and valid relative links.
