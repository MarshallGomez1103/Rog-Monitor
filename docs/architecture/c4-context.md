# C4 Level 1: System Context

**Audience:** New contributors and stakeholders.
**Decision supported:** Understand what ROG Monitor interacts with, where hardware access crosses privilege boundaries, and which external network connections exist.

ROG Monitor is a local hardware telemetry monitor, fan/power control center, and optional multi-host SSH viewer for ASUS ROG laptops and Linux systems (with secondary Windows and macOS reader support). Unprivileged telemetry reads run in the user session, while hardware writes cross an explicit root privilege boundary via PolicyKit (`polkit`) and `systemd`.

```mermaid
flowchart LR
    user["User / Gamer (Desktop GUI, Rich TUI, or CLI)"]
    app["ROG Monitor (src/rog_monitor/, desktop/) — Telemetry monitor, control center, and fleet viewer"]
    kernel["Hardware & Kernel Interfaces (/sys/class/hwmon, sysfs, /proc, asus-wmi, asus-armoury, amdgpu, NVML, D-Bus)"]
    priv["Root Privilege Boundary (scripts/rog-helperd.py, systemd/, polkit)"]
    github["GitHub (Git Remote Updates, Issue Drafts, GitHub Pages site/)"]
    fleet["Optional Remote Hosts (SSH + .cache/rog-monitor/rog-monitor.pyz)"]

    user -->|"Views metrics, edits fan curves, triggers actions"| app
    app -->|"Reads sensors, power, processes, Aura state"| kernel
    app -->|"Requests privileged writes (Unix socket or pkexec)"| priv
    priv -->|"Applies fan curves, power limits, charge cap, GPU clocks"| kernel
    app -->|"Checks/fetches updates and opens issue drafts"| github
    app -->|"Polls read-only snapshots over SSH"| fleet
```

## External Actors & Systems

| Actor / System | Role | Interface & Boundary | Repo Paths |
| --- | --- | --- | --- |
| User / Gamer | Operates dashboard, overlay, TUI, or CLI | Local GUI window, terminal (`rich`), or `--json` / `--json-stream` CLI | `src/rog_monitor/cli.py`, `src/rog_monitor/ui.py`, `desktop/renderer/index.html` |
| Kernel & Hardware Interfaces | Exposes CPU, GPU, fan, power, disk, and RGB state | Unprivileged reads from `sysfs`, `hwmon`, `/proc`, `NVML` (`ctypes`), `amdgpu`, `asus-wmi`, `asus-armoury`, `D-Bus` (`asusctl`, `supergfxctl`, `tuned-ppd`), MangoHud CSV | `src/rog_monitor/app.py`, `src/rog_monitor/hwmon.py`, `src/rog_monitor/gpu.py`, `src/rog_monitor/power_control.py` |
| Root Privilege Boundary | Executes validated hardware writes as `root` | Socket-activated daemon (`rog-helperd.py` via `pkcheck`) or `/usr/bin/pkexec` + `systemd` units | `scripts/rog-helperd.py`, `scripts/rog-ctl.sh`, `systemd/`, `polkit/` |
| GitHub & Pages | Distributes updates, issue templates, and static docs | Explicit user-triggered update/fetch, browser issue link, static HTML in `site/` | `src/rog_monitor/tui_update.py`, `desktop/src-tauri/src/update_plan.rs`, `site/` |
| Optional Remote Hosts | Monitored servers in Fleet mode | Read-only SSH (`BatchMode=yes`, `StrictHostKeyChecking=yes` with dedicated `fleet_known_hosts`) | `src/rog_monitor/fleet.py`, `src/rog_monitor/fleet_runner.py` |

## Related Documents

- [C4 Level 2: Containers](c4-containers.md)
- [C4 Level 3: Backend Components](c4-components-backend.md)
- [4+1 Architectural Views](4plus1.md)
- [Architecture Overview & Security](../ARCHITECTURE.md)
