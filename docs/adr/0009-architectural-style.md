# ADR-0009: Ports and adapters per OS behind an NDJSON contract

- Status: accepted
- Applies to: `src/rog_monitor/`, `tests/test_architecture_fitness.py`, `tests/test_contract.py`, `desktop/test/contract.test.js`

## Context

ROG Monitor spans multiple presentation surfaces (a Rich terminal UI, an Electron
desktop client, and a Plasma widget), multiple operating systems (Linux sysfs/hwmon,
Windows WinAPI/LibreHardwareMonitor, macOS `libSystem`/`ioreg`), and a strict
root-privilege boundary (ADR-0001). Without explicit dependency rules, UI views
accumulate direct imports of hardware readers, serialization modules acquire
clock or config coupling, and new modules bypass the composition root.

At the same time, parts of the codebase carry intentional or frozen co-locations:
`fans.py` combines fan-curve defaults, config persistence, and hwmon reads under
a fan-backend stability freeze, and a small set of interactive TUI panels call
legacy control or disk helpers directly.

## Decision

The Python package `src/rog_monitor/` follows a layered **Ports and Adapters**
(hexagonal) architecture per OS, stitched together at a single composition root
and emitting versioned NDJSON snapshots (`ADR-0004`) over stdout:

1. **Composition root (`composition`)**: `app.py`, `cli.py`, `__main__.py`,
   `fleet_cli.py`. The only layer allowed to select OS-specific adapters (`_os_name()`,
   `App.__init__`, `_init_windows_readers`, `_init_mac_readers`), instantiate readers,
   and wire TUI or NDJSON output (`run_once`, `run_json`).
2. **Pure protocol contracts (`protocol_pure`)**: `telemetry_protocol.py`,
   `widget_summary.py`. Pure Python standard library only; zero `rog_monitor.*`
   imports so snapshot encoding and widget summaries remain deterministic and
   dependency-free.
3. **Driven adapters (`readers_collectors`)**: `cpu.py`, `cpu_info.py`, `gpu.py`,
   `gpu_clocks.py`, `gpu_info.py`, `hwmon.py`, `power.py`, `platform_profile.py`,
   `sysinfo.py`, `procs.py`, `provenance.py`, `drivers.py`, `fps.py`, `winsys.py`,
   `macsys.py`, `disk_depth.py`, `disk_usage.py`, `disk_reveal.py`,
   `disk_trash.py`, `rgb_devices.py`, `openrgb_music.py`, `amdgpu_ctl.py`,
   `native_bench.py`, `gpu_pathtrace.py`. These modules may depend only on
   `readers_collectors` and `shared` primitives. They must never import
   `composition`, `ui_views`, `ui_tui`, `protocol_pure`, `storage_helper`,
   `domain_control`, or `i18n_catalog`.
4. **Domain & hardware control (`domain_control`)**: `actions.py`, `aura.py`,
   `benchmarks.py`, `fans.py`, `fleet.py`, `fleet_alarms.py`, `fleet_basic.py`,
   `fleet_collector.py`, `fleet_runner.py`, `game_session.py`, `power_control.py`,
   `settings.py`. Coordinates domain workflows and hardware mutations on top of
   `readers_collectors`, `storage_helper`, and `shared`. `fans.py -> hwmon, config`
   is an explicitly permitted co-location under the fan-backend freeze.
5. **Storage & privileged helper boundary (`storage_helper`)**: `helper_client.py`,
   `history_store.py`. Isolated persistence and `/run/rog-monitor/helper.sock` /
   `pkexec` boundary. May depend only on `storage_helper` and `shared` (`config.py`).
6. **Presentation (`ui_views`, `ui_tui`, `i18n_catalog`)**:
   - `ui_views` (`bench_view.py`, `cpu_info_view.py`, `drivers_view.py`,
     `gpu_info_view.py`, `history_view.py`, `provenance_view.py`): pure formatters
     limited to `ui_views` and `shared`.
   - `ui_tui` (`ui.py`, `tui_*.py`, `fleet_tui.py`, `fleet_json.py`): interactive
     TUI panels and fleet output renderers; never import `composition`,
     `protocol_pure`, or OS sensor readers.
   - `i18n_catalog` (`i18n.py`): aggregates `LABELS` dictionaries across
     `ui_views` and `ui_tui`.
7. **Shared primitives (`shared`)**: `__init__.py`, `alerts.py`, `cached.py`,
   `config.py`, `flatpak_host.py`, `graph.py`, `history.py`, `keys.py`,
   `osinfo.py`. Leaf utilities with no upward dependencies.

### Fitness enforcement

`tests/test_architecture_fitness.py` parses every `src/rog_monitor/*.py` file
with standard-library `ast.parse` and `ast.walk` (catching top-level, conditional,
and function-local deferred imports, both absolute and relative):

- Fails if any new module in `src/rog_monitor/` is omitted from `MODULE_LAYERS`.
- Fails on any import crossing disallowed layer boundaries.
- Documents existing AS-IS legacy edges (`benchmarks -> bench_view, i18n`,
  `history_view -> history_store`, `tui_disk -> disk_usage`,
  `tui_settings -> amdgpu_ctl, helper_client, power_control`, and
  `fleet_tui / fleet_json -> fleet, fleet_collector, fleet_runner, fleet_alarms`)
  in `ALLOWED_LEGACY_EDGES` rather than weakening layer rules, and fails if a
  removed legacy edge is left behind in the allowlist.

## Consequences

- New hardware collectors cannot accidentally couple to UI, protocol encoding,
  or helper persistence; CI fails immediately via AST inspection.
- Porting or mocking an OS backend requires swapping adapters in `app.py` without
  touching `telemetry_protocol.py` or `tests/test_contract.py`.
- Any new module in `src/rog_monitor/` requires an explicit layer classification
  in `tests/test_architecture_fitness.py` before tests pass.
- Legacy cross-layer edges remain visible and bounded until future slices retire
  them one by one.
