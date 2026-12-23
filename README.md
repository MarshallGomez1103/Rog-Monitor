# ROG Monitor

Real-time hardware monitor and control center for ASUS ROG laptops on Linux,
available as a terminal UI and an Electron desktop app. No telemetry, no
background internet calls, and no root access for the main monitoring path.

> ⚠️ **Early release — actively improving.** ROG Monitor is used daily and works,
> but it is still evolving: expect bugs, rough edges, and fast-moving features.
> **Linux first**. The terminal UI also runs read-only on Windows (see
> [Windows (terminal UI)](#windows-terminal-ui)) and macOS (see
> [macOS (terminal UI)](#macos-terminal-ui)), and an early, unsigned Windows desktop
> app is built by CI (see [Windows desktop app](#windows-desktop-app-unsigned-early)). The project is tested mostly on ASUS ROG hardware;
> unsupported machines degrade to read-only instead of guessing. Privileged
> actions for power, fans, and firmware are designed to be reversible, but use
> them with care. Bug reports and pull requests are welcome.

<p align="center">
  <img src="assets/screenshots/00-dashboard.png" alt="ROG Monitor dashboard: CPU, GPU, fans, history and system" width="900">
</p>

## Highlights

| | |
| --- | --- |
| 🌡️ **Everything at a glance** | CPU usage % and temperature, GPU usage / power / VRAM, fans in RPM, RAM and swap in GiB, disks with IOPS and % busy, network, battery health. |
| 🌀 **Fans that behave** | Reactive curves in all three profiles (quiet, balanced, performance): 8-point curves that start at 50 °C and map to real RPM once you run the fan calibration. If the firmware leaves a fan stuck high after the machine cools down, a watchdog notices and re-applies the curves ([details](#fans-and-the-stuck-fan-watchdog)). |
| ⚡ **Power Center** | PL1 / PL2 / Dynamic Boost / thermal target per profile, clamped to firmware limits, with a one-click factory reset. Needs `asus-armoury` or a device profile. |
| 🛡️ **Safe by design** | No telemetry. Monitoring needs no root. Privileged actions go through an allowlist and root only runs root-owned copies. Every change can be undone ([RECOVERY.md](docs/RECOVERY.md)). |
| 🔔 **Useful alerts** | CPU/GPU heat, throttling, stopped fans, power spikes, RAM / swap pressure and nearly-full disks — with cooldown and hysteresis, no spam. |
| 📈 **Honest data** | Every panel has one of six states, and a `NO DATA` notice appears if the backend stops sending samples, so stale numbers are never shown as live ([details](#widget-states-and-no-data)). |
| 🖥️ **Desktop + terminal** | Electron 45 app with 13 themes in 8 languages, and a lightweight TUI (3 color themes) for SSH or a TTY. |

What changed recently: [CHANGELOG.md](CHANGELOG.md) · what is next: [roadmap](docs/roadmap.md).

## Demo

<p align="center">
  <img src="assets/demo.gif" alt="ROG Monitor desktop demo" width="760">
</p>

## Screenshots

The top screenshot (`00-dashboard.png`) was refreshed on 2026-10-12. The
gallery below (`01`-`07`) and the demo GIF date from June 2026 (v20 era) and have not been
refreshed since, so some details (for example the history chart editor,
benchmark cards and the `NO DATA` notice) look different in the current app.

<table>
  <tr>
    <td align="center"><img src="assets/screenshots/01-dashboard.png" alt="Dashboard" width="320"><br>Dashboard</td>
    <td align="center"><img src="assets/screenshots/02-configuration.png" alt="Configuration" width="320"><br>Configuration</td>
    <td align="center"><img src="assets/screenshots/03-benchmarks-session.png" alt="Benchmarks and session" width="320"><br>Benchmarks & session</td>
  </tr>
  <tr>
    <td align="center"><img src="assets/screenshots/04-fans.png" alt="Fans" width="320"><br>Fans</td>
    <td align="center"><img src="assets/screenshots/05-system-battery.png" alt="System and battery" width="320"><br>System & battery</td>
    <td align="center"><img src="assets/screenshots/06-cpu-cores.png" alt="CPU cores" width="320"><br>CPU cores</td>
  </tr>
  <tr>
    <td align="center" colspan="3"><img src="assets/screenshots/07-tui.png" alt="TUI" width="640"><br>TUI</td>
  </tr>
</table>

## Requirements

- **Linux.** Tested mostly on ASUS ROG laptops; other machines degrade to
  read-only sensors (see [Supported hardware](#supported-hardware)).
- **Python 3** with [`rich`](https://pypi.org/project/rich/) (`rich>=13`, see
  `requirements.txt`). CI runs Python 3.12; the installer does not enforce a
  minimum version. `install.sh` creates the virtual environment for you.
- **Desktop app (optional):** Node.js 22 and npm to install and run it from a
  clone (CI uses Node 22). The app uses Electron 45. The terminal UI does not
  need Node.
- **Optional extras**, each degrading quietly when missing: `asusctl` / `asusd`
  and `asus-armoury` sysfs (power limits, Aura), `supergfxctl` (GPU mode),
  `smartmontools` (SMART), NVIDIA driver / NVML (NVIDIA telemetry), PipeWire
  (Music Mode), MangoHud (FPS), OpenRGB (third-party RGB detection).
- **Root** is only needed for the optional system integration
  (`scripts/install-system.sh`); monitoring itself needs none.

## Windows (terminal UI)

The terminal UI runs on Windows 10 and 11 as a **read-only** monitor. It reads
Windows itself through `ctypes` (no extra Python packages besides `rich`), and it
never changes power, fans or the GPU there: `p` and `g` only show a notice.

```powershell
py -m pip install rich
$env:PYTHONPATH = "src"    # from the root of a clone
py -m rog_monitor
```

Use Windows Terminal for full color and box drawing. Without any extra tool you get
CPU usage and clocks (total and per core), RAM, page file, disks, network,
battery, processes, uptime and NVIDIA GPU telemetry through NVML. Windows has no
public API for CPU temperature or fan speed, so for **temperatures, CPU watts and
fan RPM** run [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor)
with *Options -> Remote Web Server* turned on (default `http://127.0.0.1:8085`).
ROG Monitor reads its `data.json` on localhost only; set `ROG_LHM_URL` to change
the address, or to an empty value to turn it off. Config and history go under
`%APPDATA%\rog-monitor` and `%LOCALAPPDATA%\rog-monitor`.

### Windows desktop app (unsigned, early)

Every CI run builds the desktop app for Windows with Tauri and keeps it as the
`rog-monitor-windows` artifact: an installer (`ROG Monitor_<version>_x64-setup.exe`) and
the plain `rog-monitor.exe`. It is **not signed**, so SmartScreen warns the first time:
choose *More info -> Run anyway*. It needs Python 3 on `PATH` (with `py -m pip install
rich`) because the same Python backend reads the hardware, and WebView2, which Windows 10
and 11 already have. It is the same read-only monitor as the TUI on Windows: fan curves,
the root helper and the other Linux-only controls are not built into it. Not yet tried on
a real Windows PC beyond CI's start-up check.

## macOS (terminal UI)

The terminal UI runs on macOS (Apple Silicon and Intel) as a **read-only** monitor.
It reads macOS itself through `ctypes` on `libSystem` and the IOKit registry (no
extra Python packages besides `rich`, no root), and it never changes anything:
`p` and `g` only show a notice, and `--desktop` says the desktop app is Linux-only.

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
PYTHONPATH=src .venv/bin/python -m rog_monitor          # or --once / --json
```

What you get: CPU usage (total and per core; the clock speed only on Intel Macs),
RAM as Activity Monitor counts it (app + wired + compressed), swap, load average,
uptime, local volumes (`/` is the whole APFS container, like "Macintosh HD" in
Finder), network (Wi-Fi and Ethernet), battery (charge, watts, cycle count and
health), processes (other users' processes, such as `WindowServer` and
`kernel_task`, come from `ps` every 3 s) and GPU usage (Apple Silicon, AMD or Intel).

**Not exposed**: CPU and GPU temperatures, fan RPM and CPU/GPU watts. macOS only
gives them to root (`powermetrics`) or through the private SMC interface, so the
TUI says "not exposed by macOS without root" and never runs `sudo`. Config and
history use the same paths as on Linux, `~/.config/rog-monitor` and
`~/.local/share/rog-monitor` (or `$XDG_CONFIG_HOME` / `$XDG_DATA_HOME`). Covered by
mocked tests and by the `tui-macos` CI job on GitHub's macOS runners; not yet tried
on a real Mac.

## Portable terminal UI (one file)

The terminal UI also comes as a single file, `rog-monitor.pyz`, with `rich` and
its dependencies inside. It needs only Python 3 (CI tests 3.12): no clone, no venv,
no `pip install`, and it writes nothing besides the usual config and history
folders. It is the same read-only monitor on Windows and macOS, and on Linux it
reads everything the TUI reads without root; system changes still need the full
install.

```bash
python3 rog-monitor.pyz            # Windows: py rog-monitor.pyz
python3 rog-monitor.pyz --once     # or --json
```

Every CI run on GitHub builds it and keeps it as the `rog-monitor-portable`
artifact of that run. To build it yourself from a clone:

```bash
python3 scripts/build-portable.py          # writes dist/rog-monitor.pyz
```

The portable file never updates itself; download a newer one instead.

## Watching servers over SSH (fleet, early)

`monitor --fleet` shows other machines (a home server, virtual machines, cloud
instances) as cards with CPU, RAM, disk, temperature and load; Enter opens one with its
disks and processes. Read-only, over the `ssh` you already have, with nothing to install
as root on the server.

```bash
monitor --fleet-add "Ubuntu casa" ubuntu@192.168.1.20
monitor --fleet-add "AWS db" ubuntu@ec2-1-2-3-4.compute.amazonaws.com --fleet-key ~/.ssh/aws.pem
monitor --fleet
```

Keys only: Rog-Monitor never asks for or stores a password. On the first connection
press `a` to see the server's SHA256 fingerprint and accept it only if it matches the
one your provider shows; if it ever changes, that server stops with a red warning. The
server is best with Python 3.10+ (Ubuntu 22.04 and newer have it); without it a basic
mode still shows CPU, RAM, load, disks and the top processes from `/proc`, copying nothing. Each server has its own
alarms (CPU, RAM, disk, temperature, load, down for N minutes), for example
`monitor --fleet-alarm "AWS db" disk 80`; `m` silences one for 1 h, 8 h or until
tomorrow. In the desktop app, the **Servers** page shows the same cards with their disks and
top processes, and **Add server** adds one; the connections run only while that page is open. Details: [spec](docs/fleet/spec.md),
[threat model](docs/fleet/security.md).

## Security at a glance

- **No telemetry.** The only intended internet use is `git fetch` on your own
  clone: when you press **UPDATE** in the app, and once when the TUI starts, to
  offer a new version (set `ROG_MONITOR_NO_UPDATE_CHECK=1` to turn that off). The
  report button just opens GitHub in your browser. The one other socket is a loopback probe: the Aura
  code checks whether an OpenRGB server answers on `127.0.0.1:6742` (and, in
  music mode, sends it colours for the external devices it controls), which
  never leaves your machine.
- **No root required for monitoring.** Sensors are read from sysfs/hwmon as a
  normal user.
- **Allowlisted privileged actions.** Power, fan, SMART, and service changes go
  through explicit `pkexec` prompts and bounded scripts. Polkit handles the
  password; ROG Monitor never sees or stores it. Root only runs root-owned
  copies of those scripts, never files from your clone
  ([details](SECURITY.md#privilege-boundary)).
- **Double clamp before firmware writes.** Power values are clamped by the UI and
  again by the privileged helper against firmware-reported `_min` / `_max`
  values.
- **Recovery path included.** **RESET TO FACTORY** restores firmware defaults and
  `scripts/rog-monitor-safe-mode.sh` can disable root integrations from a TTY.

Threat model and reporting process: [SECURITY.md](SECURITY.md).

## Main features

### Sensors (no root)

- **CPU**: total usage %, per-core usage and temperature (P and E cores on
  hybrid CPUs), average/max,
  package temperature, frequency, count of cores over 90 °C, and thermal-throttling counter.
- **GPU**: NVIDIA (NVML, with `nvidia-smi` as fallback) and AMD (`hwmon/amdgpu`) telemetry:
  temperature, utilization, power, VRAM, core clock, and memory clock. Detects
  Hybrid / Integrated / AsusMuxDgpu (MUX) through `supergfxctl` and handles the
  dGPU being powered down.
- **Fans**: RPM, proportional bars, PWM-to-RPM calibration (measured by the
  first-run wizard or on demand), and runtime RPM caps applied by the root
  service. Fan control is ASUS-specific (see
  [Fans and the stuck-fan watchdog](#fans-and-the-stuck-fan-watchdog)).
- **System**: RAM and swap (GiB and %), real disks with NVMe temperature, IOPS and
  % busy, network, load, uptime, and battery charge limit.
- **Processes**: as many top consumers as fit in the block (up to 25 in the desktop
  app; the TUI shows 5), with CPU %,
  cores used (for example `2.35` instead of `235 %`) and RAM, and confirmation
  before closing a process.
- **SMART health**: `smartctl` through one explicit `pkexec` prompt. Without root the
  disks area also shows every disk's temperature, last/next TRIM and the last saved
  SMART self-test.
- **My system**: provenance report (manufacturer, BIOS, install estimate, disk and
  battery usage) where every value shows its source and confidence; values Linux does
  not expose, such as CPU/GPU lifetime hours, are labelled as not exposed.
- **Disk space view** (desktop app): on-demand treemap of a folder you pick, with drill-down,
  largest files and per-extension totals. Each block shows whether its space is yours or the
  system's (hatched), a bar under the map gives the path, size and share of what is under the
  pointer, and a second view groups the space by file type (video, images, games data…). A file
  or folder of yours can be moved to the trash after a confirmation; system files, other users'
  files and system folders are refused, and nothing is ever deleted for good (no trash on that
  drive means no move).
- **FPS overlay**: MangoHud log integration, opt-in.

### Desktop app (Electron + Python)

- **One page per part of the laptop**: processor, memory, each graphics card, disk and
  network, each fan, thermal, battery, power, processes, startup and services, and
  system information, next to a one-screen Summary.
- **Tools as pages**: events, lighting, benchmarks, servers and disk usage.
- **Power Center**: CPU/GPU power limit control with firmware clamps (ASUS
  hardware; see below).
- **12 palettes** x light/dark mode: Magma (default), Nebula, Ocean, Glacier, Reactor,
  Graphite, Neon, Sunset, Neon Nights, Cyberpunk, Aurora, and Dawn, all selectable in
  Settings.
- **Interactive history charts**: temperature/power or usage mode (CPU % and GPU % on
  0–100, RAM and swap in GiB on 0..total); hover shows the exact value and how many
  seconds ago it was recorded.
- **Chart editor** (the **Charts** button in the History block): choose which charts
  are shown, reorder them with the arrow buttons, **Up/Down** or
  **Alt+Up/Down**, or drag a row by its handle, and apply quick presets.
  The selection is saved by the app. Dragging uses Pointer Events (Escape cancels).
- **Gaming overlay** (opt-in, **partial**): transparent, frameless, always-on-top,
  click-through panel in a high-contrast MangoHud style (near-black background,
  bold white numbers, one coloured label per row). The **OVERLAY** button in the
  top bar (or `Ctrl+Shift+O`, or the tray menu) turns it on; the button next to
  it opens the settings, with a **live preview** of the same card at the top:
  monitor (Monitor 1 = left-most), one of 7 positions plus an X/Y offset from it
  (bounded to what fits on that monitor; **Back to the anchor** resets it), size
  **S/M/L/XL** (100–200 %, applied live), look (**Classic**, the default;
  **Plain**, text only with a black outline; **Compact row**, everything on one
  line), the **row order** (↑ ↓ buttons) and each metric on its own (CPU/GPU
  usage, temperature, watts and clock; RAM; VRAM; FPS and its 1% low, off by
  default; fan RPM; disk read/write; battery % and W; a missing reading shows
  `—`). On KDE Wayland the compositor
  ignores the position and the offset, so the settings offer an **overlay
  compatibility mode (XWayland)** that restarts the app and then honours monitor,
  corner and offset (measured on 2 monitors). A **game mode** writes its own
  marked block to `~/.config/MangoHud/MangoHud.conf` so MangoHud draws the same
  metrics inside the game (`mangohud %command%`; no fans, disk, battery or 1% low, and
  MangoHud keeps its own row order). It dims and shows `NO DATA` when samples
  stop for 6 s. Not yet verified over real fullscreen games (see roadmap and
  ADR-0007).
- **First-run wizard**: detects fans, calibrates with `pkexec`, runs CPU/GPU
  benchmarks, and tours the app.
- **Six widget states** per panel (below) and a `NO DATA` notice when the
  backend goes quiet.
- **Benchmarks** (**partial**, see roadmap): CPU/GPU runs with recorded
  conditions and p50/p95/p99. Deleting a result is no longer immediate: a 6 s
  toast offers **Undo** and puts it back where it was.
- Draggable modals, full JSON export/import, and configurable text size.

#### Tauri shell (default when built) and Electron fallback

`desktop/src-tauri/` is a desktop shell built with Tauri 2 and the system WebKitGTK
instead of a bundled Chromium. It loads the **same renderer** and the same Python
backend, and answers the same 67 IPC channels as `desktop/main.js`
(`renderer/tauri-bridge.js` defines `window.rog` with the exact preload API;
`desktop/test/tauri-bridge.test.js` checks that).

- `desktop/start.sh` (and the app-menu entry) runs the Tauri shell when
  `desktop/src-tauri/target/release/rog-monitor` is built, and Electron otherwise.
  `ROG_SHELL=electron` forces Electron; `ROG_SHELL=tauri` fails with a hint when the
  Tauri shell is not built.
- `scripts/install-desktop.sh` builds it when `cargo` and the WebKitGTK 4.1 headers are
  installed (`--electron` skips it); if they are missing or the build fails, the app
  uses Electron and the installer says what to install.
- Measured under Xvfb (1600x1000, no GPU), PSS of the whole process tree: **249 MB** for
  Tauri vs **427 MB** for Electron. On a real GPU both numbers change; re-measure with
  `scripts/measure.py --pid`.
- Manual build: `cd desktop/src-tauri && cargo build --release` (needs `webkit2gtk-4.1`
  and `libayatana-appindicator3`; see `desktop/src-tauri/README.md`).

#### Widget states and NO DATA

Each dashboard panel resolves to one of six states, so a blank value has a
reason:

| State | Meaning |
| --- | --- |
| `loading` | No sample has arrived yet (skeleton shimmer). |
| `ok` | Data present and valid. `0` is a legitimate value. |
| `empty` | A sample arrived but this block has no useful data (reader failed, no sensor, empty list). The hardware is not blamed. |
| `unsupported` | The hardware or configuration explains it, for example dGPU off by mode or a machine without battery. |
| `error` | The backend is down (explicit red chip). |
| `stale` | The backend is alive but sent nothing for more than **6 s** while the window is visible. |

When data goes `stale`, panels dim and the top bar shows **`NO DATA · N s`**
(`SIN DATOS · N s` in Spanish) instead of old numbers pretending to be live.
The state model is `desktop/renderer/widget-states.js`; the `unsupported`
state is currently drawn like `empty`.

### Fans and the stuck-fan watchdog

On ASUS laptops that expose the `asus-wmi` custom fan curve interface, ROG
Monitor manages one 8-point curve per fan for each of the three profiles
(quiet, balanced, performance). The default curves start at 50 °C, and the
`rog-profile-sync` service follows the system power profile to pick the
matching fan profile. Curves are applied by the installed root service.

Some firmware keeps fans spinning fast after a heavy load, and only rewriting
the curve brings them down. The maintainer saw this on one ROG laptop and the
same symptom is reported for another model under Windows; it has not been
checked on other models. The watchdog in `scripts/rog-profile-sync.sh`
handles it:

- Every loop (at most 30 s) it checks each fan that spins at **3000 rpm or
  more** against what its own curve asks for at the **hottest** of the CPU
  package temperature and the dGPU temperature (read without waking the dGPU).
- The expected RPM comes from your fan calibration, or from a default maximum
  RPM if you have not calibrated.
- A fan counts as stuck when it is above that expectation by more than
  `max(900 rpm, 25 %)`.
- If that lasts **60 s**, it rewrites all the curves of the active profile.
  After a re-apply it waits at least **180 s** before it can act again, and it
  logs whether the fans came back (`journalctl -u rog-profile-sync`).

This needs the root service (`sudo bash scripts/install-system.sh`). The logic
is covered by tests with a fake sysfs; a real thermal test on hardware is still
pending (see the changelog).

### RGB lighting (Aura + peripherals)

- Aura grid with firmware-detected hardware modes when exposed by ASUS.
- **Music Mode**: captures system audio through PipeWire and drives Aura
  brightness/color in real time. **Follow** picks what the light reacts to:
  automatic (finds the beat and its tempo), kick drum, snare, bass, vocals, the
  whole song, or the classic volume mode. **External keyboards and mice
  (OpenRGB)**, on by default, makes every external device that OpenRGB already
  controls follow the same colours (zones spread left to right), through
  OpenRGB's SDK server only; their own colours and mode come back when the music
  stops. The laptop keyboard is left to the music mode itself.
- Aura profiles stored in `~/.config/rog-monitor/aura.json`.
- External RGB keyboards and mice are detected generically (USB or Bluetooth,
  vendor family and HID interfaces read from sysfs; no model list, nothing is
  written to the device). With OpenRGB's SDK server running, the panel marks
  the devices OpenRGB controls; families known to be fragile (Sinowealth) are
  only shown.

### Power Center

ROG Monitor reads safe ranges from `asus-armoury` sysfs or from a device profile
at `~/.config/rog-monitor/device.json`. It never writes outside firmware-declared
minimum and maximum values.

| Control | Sysfs (`asus-armoury`) |
| --- | --- |
| CPU PL1 (sustained) | `ppt_pl1_spl` |
| CPU PL2 (burst) | `ppt_pl2_sppt` |
| GPU Dynamic Boost | `nv_dynamic_boost` |
| Thermal Target | `nv_temp_target` |

Safety guarantees:

1. Every write is clamped against firmware `_max` / `_min` values.
2. The Power Center shows current values before changing anything and requires
   explicit consent before applying.
3. **RESET TO FACTORY** restores firmware stock values.
4. Startup is read-only by default; ROG Monitor does not change power or GPU
   mode on its own. The exceptions are the per-profile limits you saved
   yourself (applied when the profile changes) and the opt-in thermal guardian
   below, which you must enable.

GPU Base Clock Offset and Memory Clock Offset use NVML when the driver supports
them. They require an extra confirmation because unstable offsets can crash the
session.

To add your own machine or tune ranges, see
[docs/supported-devices.md](docs/supported-devices.md).

### Thermal guardian (opt-in)

The thermal guardian is a root service that is installed but **not enabled**;
you turn it on from the app. In **Protection** mode it raises fan aggression
first and, if the excess is sustained, trims `nv_dynamic_boost` and, if needed,
`ppt_pl2_sppt` (PL2) in small steps, then restores them gradually. **Gaming**
mode only touches fans and never trims power. It never applies GPU clock
offsets or changes the GPU mode.

Design rule ([ADR-0005](docs/adr/0005-guardian-simulation-first.md)):
**simulation first**. Every write goes through one function; in simulation
mode (on by default the first time you enable it) the guardian logs
`[SIM] would write ...` and writes nothing, so you can read its
`decision=... reason=...` journal lines before letting it act. Further
"Guardian 2.0" work (one owner per fan/power attribute, a scheduled silent
mode, configurable response curves) is not planned. A polkit policy now keeps the
administrator password for a few minutes in the active session, so several settings in a
row ask once (see SECURITY.md); a single resident helper is still future work.

### TUI (terminal)

- Rich charts without flicker, refreshed once per second.
- Semantic colors shared with the desktop app: blue = cold, green = normal,
  orange = near limit, red = critical.
- **Three color themes** (`rog`, `ice`, `matrix`; cycle with `t`). The 12
  palettes listed above belong to the desktop app only.
- No mouse capture, so terminal selection and scrolling work normally
  ([why](docs/adr/0003-tui-mouse-off.md)).

## Installation

On Linux, one line installs or updates it, with whatever is missing (Python included):

```bash
curl -fsSL https://raw.githubusercontent.com/MarshallGomez1103/Rog-Monitor/master/get.sh | sh
```

It asks before the optional system step and can be run again to update or repair. On Bazzite and
other atomic systems, if Python is missing it says which command adds it.

From a clone:

```bash
git clone https://github.com/MarshallGomez1103/Rog-Monitor.git
cd Rog-Monitor
bash install.sh
```

`install.sh`:

1. Creates the Python environment and the `monitor` command without sudo.
2. Installs the desktop app and launchers when Node.js/npm are available.
3. At the end, asks for sudo once for optional system integration: fan service,
   thermal guardian setup, and CPU power read permissions. You can say no.

It does not install anything that automatically changes your GPU mode or power
profile.

System integration needs one `sudo bash scripts/install-system.sh`. Preview what
it will do first with `bash scripts/install-system.sh --dry-run` (no root, changes
nothing). Run it again after any update that changes `VERSION`: until you do,
privileged actions are refused, and the app offers **REINSTALL / REPAIR** under
**System -> Maintenance**. Why root only runs installed copies:
[docs/adr/0001-privilege-boundary.md](docs/adr/0001-privilege-boundary.md).

**Passwordless helpers (opt-in).** `sudo bash scripts/install-system.sh --passwordless`
(or answering yes to its one question) creates the `rog-monitor` group, adds you to it and
installs `/etc/polkit-1/rules.d/49-rog-monitor.rules`, so power limits, GPU clock offsets and
system settings (`rog-ctl.sh`) stop asking for the password in your local active session.
In that list, `rog-ctl.sh` covers reapplying the saved fan curves (`fans-restart`), the thermal guardian (on/off, mode and limits), the battery charge limit and SMART reads of any disk.
The risk: any program running as a member of that group in the local active session can call
those three root helpers without a password. They still validate their arguments and only
accept the allowlisted values and limits, they are root-owned copies in
`/usr/local/libexec/rog-monitor/`, and fan calibration and asusd setup still ask. Undo it
with `sudo bash scripts/install-system.sh --no-passwordless` or the safe-mode uninstall.
Details: [SECURITY.md](SECURITY.md).

**Updating to v22:** several root-side scripts changed in v22 (for example
`rog-profile-sync.sh`, which holds the fan watchdog). During development they changed
without a `VERSION` bump and the app could not tell your installed copies were old; v22.0.0
bumps `VERSION`, so the app now asks you to reinstall them. After updating, run
`sudo bash scripts/install-system.sh` once; otherwise the root service keeps the
previous behavior.

**Updating to v24:** `VERSION` is now 24.0.0, so the app asks once more for
`sudo bash scripts/install-system.sh`; it also installs the new polkit policy for the
root-owned helpers. The terminal UI on Windows and macOS needs none of this.

Run it with:

```bash
monitor            # terminal UI
monitor --desktop  # desktop app, or open it from the app launcher
```

### AppImage

Download the `.AppImage` from Releases, make it executable once, and open it:

```bash
chmod +x ROG-Monitor-*.AppImage
```

It needs `python3`, which ships with most Linux distributions. To build it
locally:

```bash
cd desktop
npm install
npm run dist
```

The output lands in `desktop/dist/`.

### Flatpak and Plasma widget (experimental)

* **Flatpak** (monitoring by default, built in CI, not hardware-tested yet; the controls need the host install and an opt-in override):
  [docs/FLATPAK.md](docs/FLATPAK.md) has the build steps and what works inside the sandbox.
* **KDE Plasma 6 widget** (CPU/GPU temperature, usage and profile):
  [packaging/plasma/README.md](packaging/plasma/README.md).

## Uninstall

```bash
bash uninstall.sh            # removes app, launchers, autostart and services;
                             # keeps ~/.config/rog-monitor
bash uninstall.sh --purge    # also removes configuration
```

You can also update, reinstall, or uninstall from
**System -> Maintenance** inside the app.

### TTY recovery

If a root integration causes trouble and you can only enter through a TTY
(`Ctrl+Alt+F3`):

```bash
sudo bash scripts/rog-monitor-safe-mode.sh disable
sudo bash scripts/rog-monitor-safe-mode.sh no-auto-profile
```

Troubleshooting (bad fan curve, power limit, guardian, battery limit, login
problems): [docs/RECOVERY.md](docs/RECOVERY.md).

## TUI keys

| Key | Action |
| --- | --- |
| `q` | Quit |
| `p` | Cycle power profile (`power-saver` -> `balanced` -> `performance`) |
| `g` | Change GPU mode (`Hybrid` <-> `Integrated`); press again while pending to cancel |
| `t` | Cycle color theme |
| `v` | View full event log |
| `f` | Cycle event severity filter (all -> warn and above -> critical only) |
| `e` | Export history as JSON + CSV |
| `s` | My system (provenance: source and confidence of every value; `[` / `]` page) |
| `h` | Help |
| `d` | Driver inventory (read-only; shows the update command to copy, never runs it) |
| `w` | Disk space: what takes up the most, folder by folder, yours vs the system's, or by file type (`y`). Read-only; moves with the arrows or `j`/`k`, opens with Enter or `o`, goes up with ← or `b`, `r` scans again. Works on Windows and macOS too |
| `o` | Processes: every process, sorted by CPU or RAM (`s`), with the command line; ↑/↓ or `j`/`k` move, `[`/`]` page, Enter shows user, state, threads, parent, start time and memory. When the Processes panel has no room on the main screen, a *Top CPU* line in System stands in for it |
| `c` | Settings: power profile, GPU mode, fan caps, Gaming cap, charge limit, theme, language, refresh and which of the History, System and Processes panels show. System changes are confirmed first and show the exact command; Windows and macOS are read-only |

The mouse works like in btop: a click on a key in the bar does what the key does, a click on a panel opens its view (CPU, GPU, settings, 24 h history, disk space, processes), in the process view a click selects a row (a second click shows its detail) and a click on the CPU or RAM header sorts by it, the wheel scrolls lists and pages, and a right click goes back. Shift+drag still selects text; `ROG_MONITOR_NO_MOUSE=1` turns the mouse off. While it runs, the terminal's window or tab is called **Rog-Monitor** instead of `python`.

When the TUI runs from a git clone (`scripts/install.sh`) and that clone is behind
GitHub's main branch, it asks once on start: **a** updates now (a fast-forward to `master`, moving off an old branch only when nothing would be lost, plus the Python
dependencies, never over local changes), **o** skips this version until a newer one
is out, **Esc** asks again next time. Up to three lines say what is new. Open
`monitor` again to apply the update; if `VERSION` changed, run
`sudo bash scripts/install-system.sh` again too.

## CLI

```text
monitor [--once] [--json] [--json-stream] [--json-summary] [--desktop] [--interval S]
        [--no-gpu] [--theme THEME] [--lang es|en|fr|it|pt|zh|ja|ko] [--version]
```

`--json` and `--json-stream` emit NDJSON with all sensors. The desktop app uses
that stream, and external widgets/scripts can consume it too. `--json-summary`
prints one small object (CPU/GPU temperature, usage, threshold level and the
active profile) for panel widgets such as the Plasma widget.

## Configuration

`~/.config/rog-monitor/config.json` is created on first save:

```json
{
  "lang": "en",
  "theme": "rog",
  "interval": 1.0,
  "history_seconds": 900,
  "history": { "enabled": true, "retention_days": 30 },
  "notifications": true,
  "close_action": "quit",
  "appearance": { "theme": "magma", "mode": "dark", "zoom_level": 0 },
  "alerts": {
    "cpu_temp_warn": 92,
    "gpu_temp_warn": 85,
    "cpu_power_warn": 140,
    "fan_stopped_cpu_temp": 60,
    "cooldown_seconds": 60,
    "hysteresis_temp": 3,
    "hysteresis_pct": 5,
    "throttle_min_ms": 100,
    "ram_percent_warn": 90,
    "swap_percent_warn": 80,
    "disk_percent_warn": 95
  },
  "temp_colors": {
    "cpu": [70, 85, 92],
    "gpu": [60, 75, 83]
  }
}
```

These are the defaults. `lang` is `"en"` by default; `"auto"` (follow `$LANG`)
and `es`, `fr`, `it`, `pt`, `zh`, `ja`, `ko` are also accepted. `theme` is the
TUI theme (`rog`, `ice` or `matrix`); `appearance.theme` is the desktop palette
(one of the 12 above) and `appearance.mode` is `light`, `dark` or `system`.
`history` controls the persistent long-term history (one row per minute in
`~/.local/share/rog-monitor/history.sqlite`, kept `retention_days` days, 1-365); see it
with **Long-term** in the app's History block or `l` in the TUI.
While it is on, the app also keeps, in the same folder and only for you, what the Events
page needs: the readings of the last 10 minutes (`blackbox.jsonl`), the last unexpected
shutdown (`last-shutdown.json`) and up to 90 small files with the minutes before each close
(`incidents/`). None of it leaves the computer unless you export it. Turning the history
off stops these readings; to delete what was kept, close the app and delete those files.
`close_action` is what the window's close button does: `quit`, `minimize`, `tray` or
`ask`. With `tray` on a Linux desktop that shows no tray icons, the window is minimized
instead (also in the Flatpak without the opt-in host bridge, which cannot check). The
alert `*_percent_warn` values are percentages and `hysteresis_temp` is in °C.

Starting with the computer is chosen in the app's settings: **Do not start**, **In the
background** or **With the window open**. It is not a key of this file: the choice is the
login entry `~/.config/autostart/rog-monitor.desktop`. With `--background` in its command
the app waits in the tray, or minimized when the desktop shows no tray icons, and
monitoring stays paused until you open it (unless the game overlay is on); with no flag
the window opens. An entry written by an earlier version (`--minimized`) keeps starting
minimized until you choose again. The Flatpak cannot set this up.

`temp_colors` defines personal temperature bands: `[green_before,
yellow_before, orange_before]`. Above the last value, the UI turns red.

The file also holds state the desktop app maintains for itself (dashboard
layout, Aura draft, measured fan maximums); you normally do
not edit those by hand.

These values are editable from the desktop app's **ALERTS** modal.

## Supported hardware

### Device profiles

The repo includes community device profiles (`src/rog_monitor/device_profiles.json`)
and can also read live firmware ranges from sysfs. Which models are covered, and
how well each has been tested, is listed in
[docs/supported-devices.md](docs/supported-devices.md); do not assume your model
is covered. Public profiles must avoid personal data and use only the technical
identifiers needed to detect the device.

### Generic sensors (read-only, any Linux machine that exposes them)

The sensor layer enumerates hwmon directly, so a machine exposing standard chips
can show these without extra configuration. Not every machine exposes every
sensor, and this path has been tested mostly on ASUS ROG hardware:

- **CPU**: `coretemp` (Intel), `k10temp` / `zenpower` (AMD); `x86_pkg_temp`,
  `cpu_thermal` or `soc_thermal` as a fallback on other machines
- **GPU**: NVIDIA through NVML (`nvidia-smi` as fallback); AMD through `amdgpu`
  hwmon (with an iGPU and a dGPU, the one with more VRAM is shown)
- **Disk temperature**: NVMe (`Composite`, also with native NVMe multipath as on
  Fedora) and SATA drives with the `drivetemp` kernel module
- **Fans (read)**: any chip exposing `fan*_input`
- **Power profile (read)**: `platform_profile` / power-profiles-daemon

Missing sensors degrade quietly to `N/A`.

### ASUS-only features

These need ASUS-specific interfaces and do nothing on other machines: fan curves
and the stuck-fan watchdog (`asus-wmi` custom fan curves), PL1 / PL2 / Dynamic
Boost / thermal target (`asus-armoury`, or a device profile), Aura lighting
(`asusctl`) and the thermal guardian. Several also need the optional root
integration.

### Add your machine

See [docs/supported-devices.md](docs/supported-devices.md) for:

- Reading safe ranges from `asus-armoury` sysfs or Armoury Crate on Windows.
- The schema for `src/rog_monitor/device_profiles.json`.
- Creating a local profile at `~/.config/rog-monitor/device.json`.
- Current public model support.

## No telemetry, no network

No data is sent to any server. The only allowed network actions are the update
button and the TUI's check on start (`git fetch` on your own clone; turn the check
off with `ROG_MONITOR_NO_UPDATE_CHECK=1`) and the report button, which opens GitHub
with system information pre-filled. ROG Monitor never runs `git push`. The only
other socket is the loopback probe to a local OpenRGB server
(`127.0.0.1:6742`) described under Security. The fleet view opens SSH connections
only to the servers you add yourself with `--fleet-add`, and only while it is open.

## Quality gates

CI (GitHub Actions) fails if Python line coverage drops below **80 %** (the
`unittest` suites run under `coverage`) or if Node line coverage drops below
**90 %** (`node --test` with coverage). It also runs the i18n validator and an
Electron end-to-end smoke test. Run the same checks locally:

```bash
python -m coverage run --source=src/rog_monitor -m unittest discover -s tests
python -m coverage report --fail-under=80
node --test --experimental-test-coverage --test-coverage-lines=90 desktop/test/*.test.js
node scripts/validate-i18n.mjs
node scripts/check-docs.mjs   # README / CHANGELOG still say what the code does
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md): components, data flow, privilege
  boundary, and the [decision records](docs/adr/0001-privilege-boundary.md).
- [Security](SECURITY.md): threat model, privilege boundary, reporting.
- [Recovery](docs/RECOVERY.md): fixing fans, power limits, guardian or login
  problems from a TTY.
- [Benchmarks](docs/BENCHMARKS.md): how results are measured and compared.
- [Supported devices](docs/supported-devices.md): compatibility matrix and how
  to add your machine.
- [Translating](docs/TRANSLATING.md), [Contributing](CONTRIBUTING.md),
  [Roadmap](docs/roadmap.md).

## License

MIT
