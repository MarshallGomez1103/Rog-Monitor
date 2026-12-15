# C4 Level 3: Python Backend Components (`src/rog_monitor/`)

**Audience:** Backend developers modifying `src/rog_monitor/`.
**Decision supported:** Locate where each sensor reader, stream encoder, persistence module, and control subsystem lives before making changes.

The Python backend (`src/rog_monitor/`) uses the Python standard library exclusively for core sampling, persistence, and streaming, with `rich` used only by the TUI views. `App` (`src/rog_monitor/app.py`) orchestrates per-tick sampling, resilience fallbacks, alert evaluation, history accumulation, and NDJSON serialization.

```mermaid
flowchart LR
    cli["CLI & Entrypoint (src/rog_monitor/cli.py)"]
    app["Sampling Coordinator (src/rog_monitor/app.py)"]
    collectors["Hardware & OS Readers (cpu.py, gpu.py, fans.py, power.py, sysinfo.py, procs.py, hwmon.py, provenance.py, winsys.py, macsys.py)"]
    cached["Async Cache & Backoff (src/rog_monitor/cached.py)"]
    alerts["Alert & Session Engine (src/rog_monitor/alerts.py, game_session.py)"]
    proto["Stream Protocol (src/rog_monitor/telemetry_protocol.py)"]
    history["History Store (src/rog_monitor/history.py, history_store.py, history_view.py)"]
    fans["Fan Curve & Guardian (src/rog_monitor/fans.py, scripts/rog-profile-sync.sh, scripts/rog-thermal-guardian.sh)"]
    power_rgb["Power & Aura/RGB (src/rog_monitor/power_control.py, platform_profile.py, amdgpu_ctl.py, aura.py, openrgb_music.py, rgb_devices.py)"]
    fleet["SSH Fleet Client (src/rog_monitor/fleet.py, fleet_collector.py, fleet_runner.py, fleet_alarms.py, fleet_tui.py)"]
    bench["Benchmarks & Vulkan Tracer (src/rog_monitor/benchmarks.py, gpu_pathtrace.py, src/rog_monitor/native/vk_pathtrace.c, native_bench.py, bench_view.py)"]
    disk["Disk Usage & Trash (src/rog_monitor/disk_usage.py, disk_depth.py, disk_trash.py, disk_reveal.py)"]
    updater["Updater (src/rog_monitor/tui_update.py)"]
    tui["TUI Views (src/rog_monitor/ui.py, tui_disk.py, tui_procs.py, tui_settings.py, tui_fanstore.py, tui_i18n.py)"]
    flight["Flight Recorder [Planned] (ring-buffer crash bundle; not yet implemented AS-IS)"]

    cli -->|"Parses flags & launches TUI or JSON stream"| app
    app -->|"Polls per tick"| collectors
    collectors -->|"Wraps slow D-Bus/CLI sources"| cached
    app -->|"Evaluates thresholds & game context"| alerts
    app -->|"Appends ring series & 1-min rollups"| history
    app -->|"Serializes schema-1 / schema-2 NDJSON"| proto
    app -->|"Drives Rich Live layout"| tui
    app -->|"Reads fan state & guardian status"| fans
    app -->|"Reads armoury limits & Aura state"| power_rgb
    cli -->|"Dispatches subcommands & views"| fleet
    cli -->|"Runs on-demand benchmarks"| bench
    tui -->|"Invokes disk, update, fan views"| disk
    tui -->|"Invokes update check/apply"| updater
    app -.->|"Planned: captures 5-min ring buffer"| flight
```

## Component Inventory

| Component | Responsibility | Key Modules (`src/rog_monitor/` unless noted) |
| --- | --- | --- |
| CLI & Entrypoint | Parses `--json`, `--json-stream`, `--interval`, `--telemetry-schema`, `--no-gpu`, theme, and language flags | `cli.py` |
| Sampling Coordinator | Initializes OS-specific readers (`Linux` / `Windows` / `macOS`), maintains 10 ring `Series` buffers, isolates failing readers with unavailable stubs, and drives the monotonic loop | `app.py` |
| Hardware & OS Readers | Reads CPU temps/freq/throttling, NVIDIA (`NVML`/`nvidia-smi` with dGPU sleep guard) & AMD (`amdgpu`) GPUs, fans, RAPL/battery, system/disk I/O, processes, provenance, and driver inventory | `cpu.py`, `cpu_info.py`, `gpu.py`, `gpu_info.py`, `gpu_clocks.py`, `fans.py`, `power.py`, `sysinfo.py`, `procs.py`, `hwmon.py`, `fps.py`, `provenance.py`, `drivers.py`, `winsys.py`, `macsys.py` |
| Async Cache & Backoff | Keeps the 1 Hz tick non-blocking by refreshing slow sources (`supergfxctl`, `busctl` PPD/Aura, `DriverInventory`) on daemon threads with exponential backoff | `cached.py` |
| Stream & NDJSON Protocol | Validates schema-1 snapshots and optionally encodes schema-2 `TelemetryEncoder` messages (`snapshot` every N ticks, series `delta` patches in between) | `telemetry_protocol.py`, `cli.py` |
| Fan Curve Engine & Guardian | Reads live fan RPM, active fan-curve schema/profile, and guardian JSON status written by root systemd units | `fans.py`, `scripts/rog-profile-sync.sh`, `scripts/rog-thermal-guardian.sh` |
| Alert & Session Engine | Evaluates thresholds with hysteresis, cooldown, and episode deduplication (`events` deque of 60 entries) plus game session tracking | `alerts.py`, `game_session.py` |
| History Store | Maintains in-memory `Series` ring buffers and persists 1-minute `minutes` and `disk_minutes` SQLite WAL rollups (`24h`/`7d`/`30d` queries, CSV export) | `history.py`, `history_store.py`, `history_view.py` |
| Power, Platform & Aura/RGB | Reads `asus-armoury` power controls, platform profiles, `amdgpu` controls, `asusctl` Aura lighting, and external/music RGB devices | `power_control.py`, `platform_profile.py`, `amdgpu_ctl.py`, `aura.py`, `openrgb_music.py`, `rgb_devices.py` |
| SSH Fleet Client | Validates `fleet.json` / `fleet_known_hosts`, builds hardened `ssh` commands, runs remote `.cache/rog-monitor/rog-monitor.pyz`, and evaluates fleet alarms | `fleet.py`, `fleet_collector.py`, `fleet_runner.py`, `fleet_alarms.py`, `fleet_tui.py` |
| Benchmarks & Vulkan Path Tracer | Runs CPU/GPU native benchmarks including the Vulkan path tracer (`src/rog_monitor/native/vk_pathtrace.c`) and renders benchmark results | `benchmarks.py`, `gpu_pathtrace.py`, `native_bench.py`, `bench_view.py`, `src/rog_monitor/native/vk_pathtrace.c` |
| Disk Usage & Scanner | Scans directory depth/sizes, reveals paths, and moves items to trash safely | `disk_usage.py`, `disk_depth.py`, `disk_trash.py`, `disk_reveal.py` |
| Updater | Checks repository/release update status and executes update workflows from the TUI | `tui_update.py` |
| TUI Views | Renders the Rich terminal dashboard and modal sub-views (disk, processes, settings, fan store, i18n) | `ui.py`, `tui_disk.py`, `tui_procs.py`, `tui_settings.py`, `tui_fanstore.py`, `tui_i18n.py`, `actions.py` |

## Cross-Cutting Guarantees

- **Per-Reader Isolation:** `app.py` defines typed fallback shapes (`_cpu_unavailable()`, `_gpu_unavailable()`, `_sys_unavailable()`, `_fan_meta_unavailable()`, `_vram_unavailable()`) so a single failing sensor does not break the snapshot stream.
- **Schema-2 Delta Encoding:** When `--telemetry-schema 2` is passed (used by `desktop/src-tauri/src/main.rs` and `desktop/main.js`), `TelemetryEncoder` validates finite JSON numbers, emits a full `snapshot` every `snapshot_interval` ticks (up to 30), and sends compact `delta` patches (`drop`, `append`, `replace`, `remove`) on intermediate ticks.
- **Flight Recorder *(planned)*:** A ring-buffer crash-bundle recorder is planned to export the trailing 5 minutes of telemetry and events on demand; see [4+1 Views](4plus1.md#scenario-c-crash--event-capture-as-is-vs-planned).

## Related Documents

- [C4 Level 1: System Context](c4-context.md)
- [C4 Level 2: Containers](c4-containers.md)
- [4+1 Architectural Views](4plus1.md)
