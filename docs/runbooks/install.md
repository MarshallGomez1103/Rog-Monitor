# Install Runbook

## Linux (Full Install)

Run the one-line installer from a repository clone:

```bash
bash install.sh
```

What `install.sh` runs in order:

1. `bash scripts/install.sh` (no root) — creates `.venv/`, installs `requirements.txt`, and writes `~/.local/bin/monitor`.
2. `bash scripts/install-desktop.sh` (no root, when `npm` is available) — runs `npm install` in `desktop/`, builds the Tauri shell if `cargo` and `webkit2gtk-4.1` dev headers are present (falls back to Electron otherwise), writes `~/.local/share/applications/rog-monitor.desktop`, and copies a desktop shortcut.
3. Prompts once before running `sudo bash scripts/install-system.sh` (optional, needed for fan curves, Power Center, thermal guardian, RAPL power reading, and SMART).

### Component Installers (Linux)

```bash
# 1. Terminal UI only (no sudo)
bash scripts/install.sh

# 2. Desktop app only (no sudo)
bash scripts/install-desktop.sh             # builds Tauri if toolchain + WebKitGTK 4.1 exist
bash scripts/install-desktop.sh --electron  # skips Tauri build; desktop/start.sh uses Electron

# 3. System integration (root-owned helpers + systemd units)
bash scripts/install-system.sh --dry-run    # preview every action without root
sudo bash scripts/install-system.sh         # interactive passwordless polkit prompt (default No)
sudo bash scripts/install-system.sh --passwordless     # opt-in group rog-monitor + polkit rule
sudo bash scripts/install-system.sh --no-passwordless  # remove passwordless polkit rule
```

To test the system installer into a scratch directory without root or touching systemd:

```bash
ROG_PREFIX=/tmp/rog-test bash scripts/install-system.sh
```

`scripts/install-system.sh` installs root-owned helpers under `/usr/local/libexec/rog-monitor/` and the isolated Python copy under `/usr/local/lib/rog-monitor/`, enables `rog-profile-sync.service` and `rog-monitor-helper.socket`, installs `rog-thermal-guardian.service` and `rog-battery-limit.service` (opt-in from the app), refreshes `rog-power-source.service` only if already present, installs the polkit policy when `/usr/share/polkit-1/actions` is writable, grants read-only RAPL access, and installs `smartmontools`.

Desktop shell selection in `desktop/start.sh`:
- Default: runs `desktop/src-tauri/target/release/rog-monitor` if built and newer than `VERSION`, `desktop/renderer/`, and `desktop/src-tauri/` sources; otherwise launches Electron.
- Force Electron: `ROG_SHELL=electron bash desktop/start.sh`.
- Require Tauri: `ROG_SHELL=tauri bash desktop/start.sh`.

### Flatpak (Linux, Monitoring-Only by Default)

Build and run locally with `org.flatpak.Builder` (see [docs/FLATPAK.md](../FLATPAK.md) for permissions and the opt-in host bridge):

```bash
flatpak install --user flathub org.freedesktop.Platform//25.08 org.freedesktop.Sdk//25.08 \
  org.electronjs.Electron2.BaseApp//25.08 org.flatpak.Builder

flatpak run org.flatpak.Builder --user --install --install-deps-from=flathub --force-clean build-dir \
  packaging/flatpak/io.github.marshallgomez1103.RogMonitor.json

flatpak run io.github.marshallgomez1103.RogMonitor                         # desktop app
flatpak run --command=rog-monitor io.github.marshallgomez1103.RogMonitor   # TUI
```

CI also publishes a downloadable `.flatpak` bundle (`rog-monitor-flatpak` artifact from `.github/workflows/flatpak.yml`).

## Windows (Read-Only)

### Terminal UI

```powershell
py -m pip install rich
$env:PYTHONPATH = "src"    # from the root of a clone
py -m rog_monitor
```

Or download the single-file `rog-monitor.pyz` from the CI `rog-monitor-portable` artifact and run `py rog-monitor.pyz`.

For CPU temperature, CPU watts, and fan RPM on Windows, run LibreHardwareMonitor with *Options -> Remote Web Server* enabled (`http://127.0.0.1:8085` by default; override with `ROG_LHM_URL`). Config and data live under `%APPDATA%\rog-monitor` and `%LOCALAPPDATA%\rog-monitor`.

### Desktop App (Unsigned Tauri Artifact, Early)

Every CI run builds an unsigned, read-only Windows Tauri package in the `rog-monitor-windows` artifact (`ROG Monitor_<version>_x64-setup.exe` NSIS installer and standalone `rog-monitor.exe`). It requires Python 3 on `PATH` with `rich` installed and WebView2. Linux-only controls (fan curves, power limits, root helpers) are omitted.

## macOS (Terminal UI, Read-Only)

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
PYTHONPATH=src .venv/bin/python -m rog_monitor
```

Or run `python3 rog-monitor.pyz` from the `rog-monitor-portable` CI artifact. Monitoring uses `libSystem` and IOKit without root; temperatures, fan RPM, and CPU/GPU watts are not exposed without root and `--desktop` is Linux-only. Config and data live in `~/.config/rog-monitor` and `~/.local/share/rog-monitor` (or `$XDG_CONFIG_HOME` / `$XDG_DATA_HOME`).
