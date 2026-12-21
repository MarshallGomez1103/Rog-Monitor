# ADR-0017: Derived risk-zone defaults for fan curves

- Status: accepted
- Applies to: `desktop/renderer/v25-page-fans.js`, `desktop/renderer/v25-summary.js`, `desktop/test/v25-page-fans.test.js`

## Context

The v2.5 Fans page renders a visual thermal risk zone on each fan curve editor so users can tell where sustained temperatures approach vendor limits before editing fan points. A single hard-coded threshold ignores real differences between chips and cooling designs:

- **Intel `coretemp` / AMD `k10temp` CPUs** expose package `TjMax` via `temp*_crit`, commonly around `95–105 °C`. Waiting until `TjMax` leaves no headroom before thermal throttling starts.
- **NVIDIA GPUs (NVML)** expose the driver slowdown / maximum operating temperature, which already sits just below throttling (for example `87 °C`). Subtracting a large CPU-style margin would mark normal load temperatures as risky.
- **AMD GPUs (`amdgpu`)** expose a driver critical/edge limit that varies across SKUs and readings. Without clamping, an unusually low or high sensor value could place the risk line outside a useful chart range.
- **Mid, combined, and extra fans (`fan3`, `fan4`, ...)** cool shared chassis zones or multiple heat sources rather than a single die.

Per `docs/design/copy-rules.md`, any thermal limit shown in the UI must state in plain language why the risk zone starts at that temperature and make clear that the threshold is user-editable, without adding decorative status pills or badges. Because the risk zone is strictly a renderer-side visualization and warning aid, it must not alter fan curve validation, clamping, or persistence in the backend or root helper.

## Decision

1. **Derive a default risk-zone threshold per vendor and chip:**
   - **CPU (`coretemp` / `k10temp`):** `TjMax - 15 °C` (for example `100 °C` → `85 °C`). Fall back to `85 °C` when `TjMax` is unreadable.
   - **GPU (NVIDIA NVML):** driver slowdown / max operating temperature minus `2 °C` (for example `87 °C` → `85 °C`). Fall back to `85 °C` when unavailable.
   - **GPU (AMD `amdgpu`):** driver critical/edge limit minus `15 °C`, clamped to `65..95 °C`. Fall back to `85 °C` when unavailable.
   - **Mid / combined / extra fans (`fan3`, `fan4`, ...):** `min(cpuRisk, gpuRisk)` when both CPU and GPU thresholds exist; otherwise use the paired sensor's threshold or fall back to `85 °C`.
2. **Allow per-fan user override in renderer storage:**
   - Users can edit the risk-zone threshold per fan as an integer in `55..100 °C`.
   - Persist overrides in `localStorage` under `v25RiskZone:<fanKey>` and provide a reset-to-derived action that clears the override and restores the derived default.
3. **Explain the threshold plainly with zero status chrome:**
   - Pair the control with one plain-language i18n sentence stating why the risk zone starts at that temperature (and noting it is editable).
   - Render zero status pills or badges next to the threshold or curve editor.
4. **Keep the fan control backend completely untouched:**
   - Do not modify `src/rog_monitor/fans.py` or `scripts/rog-profile-sync.sh` for risk-zone defaults or overrides.
   - All fan curve writes continue to go strictly through the existing `window.rog.setFanConfig` / `window.rog.setFanConfigMulti` IPC path.

## Consequences

- **Hardware-accurate defaults with safe fallback:** CPUs, NVIDIA GPUs, AMD GPUs, and shared chassis fans get sensible starting thresholds without failing when a sensor limit is missing.
- **User control without backend coupling:** per-fan overrides live in `localStorage` under `v25RiskZone:<fanKey>`, require no schema or NDJSON changes (`ADR-0004`), and add zero new dependencies (`ADR-0002`).
- **Clear privilege boundary (`ADR-0001`):** `src/rog_monitor/fans.py` and `scripts/rog-profile-sync.sh` remain unchanged; visual risk guidance cannot bypass backend curve safety checks or root-helper behavior.
- **Local-only override scope:** overrides are scoped to the renderer's `localStorage` on the current profile/machine and are not synced into backend fan configuration files.

## Verification

- `node scripts/check-docs.mjs` validates documentation rules, absence of private paths, and relative links.
- `node --test desktop/test/v25-page-fans.test.js` verifies vendor/chip derivation, fallbacks, clamping (`65..95 °C` for AMD, `55..100 °C` for overrides), `v25RiskZone:<fanKey>` persistence and reset, plain-language i18n explanation, and absence of status pills/badges once implemented.
- `nice -n 10 bash scripts/gate.sh --fast` validates fast lint, Python, and Node test gates.
