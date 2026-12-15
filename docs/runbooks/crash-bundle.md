# Crash & Diagnostics Bundle Runbook

Use these AS-IS logs and commands to inspect crashes, sensor errors, alerts, or service failures.

## 1. Error Logs on Disk

Data files default to `~/.local/share/rog-monitor/` (or `$XDG_DATA_HOME/rog-monitor` on Linux/macOS, `%LOCALAPPDATA%\rog-monitor` on Windows):

- **Python backend / TUI errors**: `~/.local/share/rog-monitor/error.log` (`ERROR_LOG` in `src/rog_monitor/app.py`).
- **Desktop app (Electron) errors**: `~/.local/share/rog-monitor/errors.jsonl` (newline-delimited JSON written by `appendErrorLog()` in `desktop/main.js`, capturing `window-error`, `unhandled-rejection`, and main-process failures).

```bash
tail -n 60 ~/.local/share/rog-monitor/error.log
tail -n 60 ~/.local/share/rog-monitor/errors.jsonl
```

## 2. Alerts, Events & Recorded Game Sessions

- **Live alert engine (`src/rog_monitor/alerts.py`)**: `AlertEngine.events` retains the last 60 `(time, level, message, category, ctx)` entries (`cpu`, `gpu`, `fan`, `disk`, `ram`, `power`, `system`, `guardian` sources) with cooldown and hysteresis.
- **Export from desktop UI**: click the export button in the Events block (`#export-events` in `desktop/renderer/app.js`) to save the active event log as a `.txt` file.
- **Game sessions (`src/rog_monitor/game_session.py`)**: inspect saved per-session telemetry JSON files under `~/.local/share/rog-monitor/game-sessions/<id>.json`:

```bash
PYTHONPATH=src python3 -m rog_monitor.game_session list
PYTHONPATH=src python3 -m rog_monitor.game_session get --id <SESSION_ID>
```

## 3. Systemd Service Journals (Linux)

Inspect root services and the resident helper when fan curves, power limits, battery limit, or guardian actions fail:

```bash
journalctl -b -u rog-profile-sync.service -u rog-thermal-guardian.service \
  -u rog-battery-limit.service -u rog-power-source.service \
  -u rog-monitor-helper.service --no-pager -n 100
```

## 4. One-Shot Hardware Snapshot

Capture a single JSON snapshot for debugging (scrub hostnames, serials, or paths before sharing externally):

```bash
PYTHONPATH=src python3 -m rog_monitor --json
```

> **Planned (v25 — not yet implemented):** One-click 5-minute flight-recorder crash bundle `.zip` export combining a rolling telemetry ring buffer, `error.log` / `errors.jsonl`, recent journal lines, and sanitized configuration into a single archive.
