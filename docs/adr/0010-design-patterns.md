# ADR-0010: Design patterns anchored to real seams

- Status: accepted
- Applies to: `src/rog_monitor/`, `desktop/`, `scripts/`

## Context

Design patterns in this repository should reflect concrete maintainability seams
that already exist in the codebase—cross-platform reader dispatch, privilege
isolation, profile-dependent fan curves, decoupled NDJSON telemetry, and safe
privileged command execution—rather than speculative abstractions.

## Decision

Standardize and document the following design patterns anchored to verified
modules, symbols, and test suites:

### Creational

1. **Factory per platform** (Implemented)
   - **Seam**: `src/rog_monitor/app.py` (`_os_name()`, `App.__init__`,
     `_init_windows_readers()`, `_init_mac_readers()`, and fallback constructors
     `_cpu_unavailable()`, `_gpu_unavailable()`, `_sys_unavailable()`,
     `_fan_meta_unavailable()`, `_vram_unavailable()`).
   - **Rationale**: Keeps OS branching out of readers and views while supplying
     identical schema shapes (including null-safe fallback payloads on errors).
   - **Verified by**: `tests/test_app_orchestration.py`, `tests/test_winsys.py`,
     `tests/test_macsys.py`.

2. **Builder for diagnostic/crash report bundles** (Planned)
   - **Seam**: Planned diagnostic bundle assembly combining version metadata,
     redacted configuration, recent error log excerpts, and latest snapshot state.
   - **Rationale**: Deferred until a dedicated diagnostic export slice lands; no
     speculative builder boilerplate is added beforehand.

### Structural

3. **Adapter per sensor source** (Implemented)
   - **Seam**: Uniform reader interfaces across Linux (`CpuReader` in `cpu.py`,
     `GpuReader` in `gpu.py`, `FanReader` in `fans.py`, `BatteryReader` and
     `RaplReader` in `power.py`, `SysReader` in `sysinfo.py`, `ProcReader` in
     `procs.py`, `ProvenanceReader` in `provenance.py`), Windows (`WinCpuReader`,
     `WinGpuReader`, `WinFanReader`, `WinPowerReader`, `WinBatteryReader`,
     `WinSysReader`, `WinProcReader`, `NoAura`, `NoPowerControl` in `winsys.py`),
     and macOS (`MacCpuReader`, `MacCpuInfoReader`, `MacGpuReader`,
     `MacFanReader`, `MacPowerReader`, `MacBatteryReader`, `MacSysReader`,
     `MacProcReader` in `macsys.py`).
   - **Rationale**: Normalizes sysfs/hwmon, NVML, WinAPI/LibreHardwareMonitor,
     and `libSystem`/`ioreg` differences behind uniform `read()` / `meta()` /
     `read_watts()` contracts.
   - **Verified by**: `tests/test_metrics.py`, `tests/test_backend_robustness.py`,
     `tests/test_power_fake_sysfs.py`, `tests/test_procs_fixtures.py`,
     `tests/test_provenance.py`, `tests/test_winsys.py`, `tests/test_macsys.py`.

4. **Facade over root helper & privilege checks** (Implemented)
   - **Seam**: `src/rog_monitor/helper_client.py` (`eligible()`, `available()`,
     `split_pkexec()`, `request()`), mirrored on the Electron side by
     `desktop/helper-client.js` (`eligible()`, `available()`, `toResult()`,
     `request()`) and `desktop/priv.js` (`HELPERS`, `resolveHelper()`,
     `pkexecArgv()`, `amdgpuArgs()`, `guardianArgs()`, `powerArgs()`,
     `validateFanCurves()`).
   - **Rationale**: Hides Unix socket framing (`/run/rog-monitor/helper.sock`),
     root-ownership/version verification, argument validation, and `pkexec`
     fallback rules (ADR-0001) behind small explicit entry points.
   - **Verified by**: `tests/test_helperd.py`,
     `tests/test_power_control_flows.py`, `desktop/test/helper-client.test.js`,
     `desktop/test/priv.test.js`.

### Behavioral

5. **Strategy for fan curve evaluation** (Implemented)
   - **Seam**: `src/rog_monitor/fans.py` (`DEFAULT_FAN_CURVES["profiles"]`
     table-driven curve definitions per profile, `load_caps()`, `guardian_status()`,
     `FanReader`) synchronized with `scripts/rog-profile-sync.sh`.
   - **Rationale**: Separates per-profile curve selection (`performance`,
     `balanced`, `quiet`) and hardware application from UI presentation and
     monitoring loops.
   - **Verified by**: `tests/test_fan_defaults.py`,
     `tests/test_fans_capabilities.py`, `tests/test_fans_config.py`,
     `desktop/test/fan-curve-model.test.js`.

6. **Observer for telemetry stream** (Implemented)
   - **Seam**: `src/rog_monitor/app.py` (`App.snapshot_json()`,
     `App.run_json()`) and `src/rog_monitor/telemetry_protocol.py`
     (`TelemetryEncoder.encode()`), pushing immutable JSON lines consumed
     independently by `AlertEngine` (`alerts.py`), `history_store.py`, TUI
     renderers (`ui.py`), and Electron IPC/widgets.
   - **Rationale**: Decouples sampling cadence and schema-2 delta encoding from
     consumers, enforcing ADR-0004 additive schema stability.
   - **Verified by**: `tests/test_contract.py`,
     `tests/test_telemetry_protocol.py`, `tests/test_alerts.py`,
     `tests/test_history_store.py`, `desktop/test/contract.test.js`,
     `desktop/test/telemetry-protocol.test.js`.

7. **Command for privileged & reversible actions** (Partial baseline / Planned)
   - **Seam (baseline)**: `desktop/priv.js` closed `HELPERS` allowlist and typed
     argument builders (`powerArgs()`, `amdgpuArgs()`, `guardianArgs()`,
     `validateFanCurves()`), plus `src/rog_monitor/app.py` (`name_terminal()`
     returning an explicit `restore()` undo closure).
   - **Rationale**: Full command objects encapsulating confirmation gates,
     structured audit logging, and reversible state rollback for privileged
     actions are planned as incremental enhancements rather than speculative
     wrappers around today's helper scripts.
   - **Verified by**: `desktop/test/priv.test.js`, `tests/test_actions.py`,
     `tests/test_power_validation.py`.

## Consequences

- New OS integrations add a reader adapter and register it inside `app.py`'s
  platform factory without altering protocol or UI code.
- Any new privileged helper path must extend the `desktop/priv.js` and
  `helper_client.py` facades rather than invoking `pkexec` ad hoc.
- Planned patterns (diagnostic Builder, full privileged Command audit/undo)
  are tracked explicitly as future seams with zero dead code today.
