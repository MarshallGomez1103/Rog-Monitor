# 4+1 Architectural Views

**Audience:** Engineers reviewing system structure, concurrency, deployment topology, and end-to-end runtime flows.
**Decision supported:** Verify how the logical domain, codebase organization, runtime processes, physical nodes, and key operational scenarios fit together (AS-IS vs. planned).

## 1. Logical View

The core domain revolves around immutable per-tick sensor snapshots, time-windowed series, threshold events, persisted 1-minute rollups, hardware profiles, and remote fleet servers.

```mermaid
classDiagram
    class Snapshot {
        +int schema
        +string version
        +dict cpu_gpu_fans_power_sys
        +dict series
        +list events
    }
    class TelemetryMessage {
        +int schema = 2
        +string type
        +string stream
        +int seq
        +dict series_patches
    }
    class Series {
        +int history_seconds
        +list values
    }
    class AlertEvent {
        <<5-tuple AS-IS>>
        +tuple entry "(time, level, message, category, ctx)"
    }
    class FanCurve {
        +string mode
        +list points
    }
    class Profile {
        +string name
        +dict fan_and_power_settings
    }
    class HistoryMinuteRow {
        +int ts
        +int n
        +float avg_and_max_metrics
        +dict disk_minutes
    }
    class FleetServer {
        +string alias
        +string host
        +string user
        +int port
        +dict alarms
    }

    Snapshot "1" --> "*" Series : contains windows
    Snapshot "1" --> "*" AlertEvent : embeds deque(60)
    Snapshot "1" --> "1" TelemetryMessage : encoded by TelemetryEncoder
    Snapshot ..> HistoryMinuteRow : aggregated per minute
    Profile "1" --> "*" FanCurve : configures (fans.py)
```

*Note:* In `src/rog_monitor/alerts.py`, each `AlertEvent` is currently a 5-tuple `(time, level, message, category, ctx)` rather than a record class. `FanCurve` and `Profile` structures are managed in `src/rog_monitor/fans.py`.

## 2. Development View

The repository is split by runtime technology with zero third-party Python dependencies beyond `rich` for the TUI:

- **`src/rog_monitor/`**: Python core package (readers, `app.py`, `telemetry_protocol.py`, `history_store.py`, `fleet.py`, `alerts.py`, `ui.py`, and native C benchmark `src/rog_monitor/native/vk_pathtrace.c`).
- **`desktop/src-tauri/`**: Rust Tauri 2 shell (`main.rs`, `backend.rs`, `commands.rs`, `helperd.rs`, `fans.rs`, `disk_scan.rs`, `update_plan.rs`, `fleet.rs`, `privb.rs`).
- **`desktop/` & `desktop/renderer/`**: Legacy Electron shell (`main.js`, `preload.js`, `priv.js`, `update-plan.js`) and shared frontend assets (`index.html`, `app.js`, `fan-curve-model.js`, `event-detail.js`).
- **`scripts/`, `systemd/`, `polkit/`**: Root-owned helpers (`rog-helperd.py`, `rog-ctl.sh`, `rog-py.sh`, `rog-profile-sync.sh`, `rog-thermal-guardian.sh`), unit/socket definitions, and PolicyKit action XML.
- **`tests/` & `desktop/test/`**: Python `unittest` suite (including `test_contract.py`) and Node `node:test` contract checks.
- **Layer enforcement *(planned)*:** Automated AST import-layer fitness tests are planned to enforce strict dependency boundaries inside `src/rog_monitor/` (not yet active AS-IS).

## 3. Process View

```mermaid
flowchart LR
    gui["Desktop Process (Tauri 2 or Electron)"]
    py["Python Core Process (--json-stream --interval 1)"]
    cache["Daemon Threads (Cached: supergfxctl, busctl, drivers)"]
    lock["history.lock (flock / msvcrt single-writer)"]
    helper["rog-helperd.py (systemd socket /run/rog-monitor/helper.sock)"]
    guardian["rog-thermal-guardian.service (background root daemon)"]
    diskscan["Tauri Parallel Disk Scanner (desktop/src-tauri/src/disk_scan.rs)"]

    gui <-->|"NDJSON stdout / SIGSTOP-SIGCONT / 5s watchdog"| py
    gui -->|"Spawns parallel worker threads"| diskscan
    py -->|"Non-blocking async refresh"| cache
    py -->|"1-min flush when lock held"| lock
    gui -->|"JSON line + SO_PEERCRED + pkcheck"| helper
    guardian -->|"Writes status JSON read by FanReader"| py
```

- **Sampling Cadence:** `App` uses a monotonic deadline (`_next_deadline` in `src/rog_monitor/app.py`) defaulting to 1 Hz, primes delta readers for 0.5 s before emitting the first line, and isolates tick exceptions to `DATA_DIR / "error.log"`.
- **Idle Power Saving:** When windows are hidden/minimized and the overlay is closed, the desktop shell pauses the backend with `SIGSTOP` and resumes with `SIGCONT`.
- **Single-Writer SQLite:** Both TUI and Desktop can run concurrently; `HistoryStore` acquires `history.lock` (`fcntl.flock` on Unix, `msvcrt` on Windows) so only one process writes `minutes` and `disk_minutes` rows while the other retries once per minute.
- **Parallel Disk Scanning:** In Tauri 2, `desktop/src-tauri/src/disk_scan.rs` runs directory traversal on bounded parallel worker threads managed through `AppState.disk_scan` (`desktop/src-tauri/src/main.rs`) so scans do not block the UI or Python sampling loop.
- **Helper IPC:** `scripts/rog-helperd.py` is socket-activated by `rog-monitor-helper.socket`, authorizes each peer via `SO_PEERCRED` + `pkcheck`, enforces an allowlist of 3 helpers (`rog-ctl.sh`, `apply-power-control.sh`, `apply-gpu-clocks.sh`), and exits after `IDLE_EXIT_S = 120` seconds idle.

## 4. Physical View

- **Primary Laptop / Desktop Node:**
  - *User space:* Desktop app (Tauri 2 / Electron) + Python core + config under `~/.config/rog-monitor/` + SQLite WAL history at `$XDG_DATA_HOME/rog-monitor/history.sqlite` (`0700` dir, `0600` file).
  - *Root space:* Installed copies under `/usr/local/libexec/rog-monitor/` (`0755`, `root:root`), `/usr/local/lib/rog-monitor/`, `/etc/systemd/system/rog-*.service`, `/run/rog-monitor/helper.sock`, and `/usr/share/polkit-1/actions/org.rogmonitor.helpers.policy`.
- **Optional Remote Fleet Nodes:** Linux servers accessed over SSH (`BatchMode=yes`, `StrictHostKeyChecking=yes` against `fleet_known_hosts`) running the read-only collector at `.cache/rog-monitor/rog-monitor.pyz`.
- **GitHub:** Hosts the remote Git repository for user-initiated updates and GitHub Pages (`site/`).

## 5. +1 Scenarios

### Scenario A: Apply a Fan Curve (AS-IS)

```mermaid
sequenceDiagram
    actor User
    participant UI as Renderer (fan-curve-model.js)
    participant Shell as Tauri (fans.rs) / Electron (main.js)
    participant Auth as pkexec / rog-helperd.py
    participant Sys as rog-profile-sync / hwmon sysfs

    User->>UI: Edits curve points and clicks Apply
    UI->>Shell: IPC rog_call / invoke fan save & apply
    Shell->>Shell: Validates curve bounds (fans.rs / main.js); Tauri serializes FIFO tickets (order.rs)
    Shell->>Auth: Requests privileged execution (pkexec / helper.sock)
    Auth->>Sys: Authorizes via polkit and runs root helper
    Sys-->>User: Writes hwmon PWM curve & restarts rog-profile-sync.service
```

### Scenario B: Application Update (AS-IS)

1. The user triggers an update check from the Desktop UI (`desktop/src-tauri/src/update_plan.rs` or `desktop/update-plan.js`) or TUI (`src/rog_monitor/tui_update.py`).
2. The updater inspects repository/version state and builds an explicit update plan without unattended background auto-updates.
3. On user confirmation, it fetches/applies the update and notifies if root helpers under `/usr/local/libexec/rog-monitor/` require re-installation (`VERSION` mismatch check).

### Scenario C: Crash & Event Capture (AS-IS vs. Planned)

- **AS-IS:** `AlertEngine.check()` (`src/rog_monitor/alerts.py`) detects threshold crossings (with temperature/power hysteresis, cooldown, and deduplication) and appends structured entries to a 60-item `events` deque (`source`, `type`, `category`, `value`, `threshold`, `ts_epoch`, `count`, `key`), surfaced in `desktop/renderer/event-detail.js` alongside `game_session.py` context. Unhandled sampling exceptions append tracebacks to `DATA_DIR / "error.log"`.
- **Planned *(not yet implemented AS-IS)*:** A continuous in-memory ring-buffer flight recorder that exports a 5-minute diagnostic crash bundle on game crash or user request.

## Related Documents

- [C4 Level 1: System Context](c4-context.md)
- [C4 Level 2: Containers](c4-containers.md)
- [C4 Level 3: Backend Components](c4-components-backend.md)
