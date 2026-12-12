# Flatpak (monitoring only)

`packaging/flatpak/` holds a Flatpak manifest that packages the **desktop app (Electron)**
and the **terminal monitor (TUI)** as `io.github.marshallgomez1103.RogMonitor`.

**Status: experimental, not built yet.** The manifest, the `.desktop` file and the AppStream
metainfo are validated statically (JSON, `desktop-file-validate`, `appstreamcli validate`,
`tests/test_flatpak_packaging.py`), but nobody has run `flatpak-builder` on it or used the
result on an ASUS laptop. Expect fixes after the first real build.

The Flatpak **only monitors**. Anything that changes the machine (power limits, fan curves
and calibration, GPU mode, Aura lighting, the thermal guardian, the root-side services)
still needs the normal host install (`scripts/install-system.sh`). Inside the sandbox those
controls fail with "needs root / not exposed" instead of doing anything.

## Build and run

```bash
# once: runtime, SDK and the Electron base (all 25.08)
flatpak install --user flathub org.freedesktop.Platform//25.08 org.freedesktop.Sdk//25.08 \
    org.electronjs.Electron2.BaseApp//25.08

# from the repository root
flatpak-builder --user --install --force-clean build-dir \
    packaging/flatpak/io.github.marshallgomez1103.RogMonitor.json

flatpak run io.github.marshallgomez1103.RogMonitor                         # desktop app
flatpak run --command=rog-monitor io.github.marshallgomez1103.RogMonitor   # TUI (in a terminal)
flatpak run --command=rog-monitor io.github.marshallgomez1103.RogMonitor --json-summary
```

The build has no network access except the declared sources: four pure-Python wheels
(`rich` and its dependencies, the versions in `requirements-lock.txt`) and the Electron
release zip that matches `desktop/package-lock.json`, all pinned by sha256. Python itself
comes from the freedesktop runtime. The app has no runtime npm dependencies, so there is no
`node_modules` to vendor: the build copies `desktop/` and `src/` next to the Electron binary
and runs it through `zypak-wrapper` (from the Electron base app), which replaces Chromium's
SUID sandbox inside Flatpak. Only `x86_64` is built.

On NVIDIA machines Flatpak installs the GL extension that matches the host driver
(`org.freedesktop.Platform.GL.nvidia-*`) with `flatpak update`; NVML (`libnvidia-ml`) is
expected to come from it.

## Permissions (and why)

| Permission | Why |
|---|---|
| `--socket=wayland`, `--socket=fallback-x11`, `--share=ipc`, `--device=dri` | Electron window and GPU rendering. `dri` also exposes `/dev/nvidia*`, which NVML needs. |
| `--socket=pulseaudio` | The speaker test in the Diagnostics hub. |
| `--talk-name=org.freedesktop.Notifications` | Temperature alerts as desktop notifications. |
| `--talk-name=org.kde.StatusNotifierWatcher` | Tray icon. |
| `--filesystem=xdg-config/rog-monitor:create`, `--filesystem=xdg-data/rog-monitor:create` | The same config and data folders as a host install (`~/.config/rog-monitor`, `~/.local/share/rog-monitor`), so thresholds, layout and history are shared. The launcher links the sandbox's `XDG_CONFIG_HOME`/`XDG_DATA_HOME` copy to them, because the Python backend follows XDG while `desktop/main.js` uses the `~/.config` path directly. |

Deliberately **not** in the manifest: `--talk-name=org.freedesktop.Flatpak`,
`--filesystem=host`/`home`, `--device=all`, `--share=network`, system-bus access.
`tests/test_flatpak_packaging.py` fails if one of them is added.

## What works inside the sandbox

Flatpak always bind-mounts **read-only** `/sys/block`, `/sys/bus`, `/sys/class`, `/sys/dev`
and `/sys/devices` into the sandbox (the `sysfs_dirs` list in Flatpak's `flatpak-run.c`), so
the world-readable sensors that ROG Monitor reads are there without any extra permission.
There is no such thing as a read-only `--filesystem=/sys` permission: the useful parts are
already read-only, writes are never possible from the sandbox, and the parts that are not
shared (`/sys/firmware`, `/sys/kernel`, `/sys/module`) cannot be added with `--filesystem`.

| Data | In the Flatpak | Notes |
|---|---|---|
| CPU/GPU/NVMe temperatures (`hwmon`, `thermal`) | yes | `/sys/class/hwmon` → `/sys/devices` |
| Fan rpm (`asus` hwmon) | yes | read only; curves and caps need the host service |
| CPU usage, per-core load, frequency, governor | yes | `/proc/stat` is not PID-namespaced; cpufreq is under `/sys/devices` |
| RAM, swap, uptime | yes | `/proc/meminfo` etc. are host-wide |
| Battery, AC adapter | yes | `/sys/class/power_supply` |
| CPU package watts (RAPL) | only if the host made `energy_uj` readable | `scripts/enable-cpu-power.sh` on the host |
| NVIDIA GPU (NVML) | expected | needs `--device=dri` (granted) and the NVIDIA GL extension; not verified |
| AMD GPU (`amdgpu` hwmon) | yes | |
| History, alerts, overlay, tray, notifications | yes | overlay over full-screen games not verified |
| Active power profile | **no** (shows —) | `busctl` is not in the runtime and `/sys/firmware/acpi/platform_profile` is not shared |
| Process list and closing processes | **sandbox only** | Flatpak gives the app its own PID namespace, so `/proc` lists only its own processes |
| Disk usage per mount | partial | the sandbox sees its own mounts; `/sys/block` and `/proc/diskstats` are fine |
| SMART | no | needs root (`pkexec`) |
| Aura / RGB, GPU mode | no | `asusctl` / `supergfxctl` are host tools |
| Power Center, fan curves, calibration, guardian, safe mode | no | `pkexec` + `systemd` on the host |
| Autostart toggle | no | it writes `~/.config/autostart`, which is not exposed (the Background portal is not used yet) |
| Maintenance (update / reinstall / uninstall) | no | use `flatpak update` / `flatpak uninstall` |
| MangoHud FPS | partial | the app cannot write `~/.config/MangoHud/MangoHud.conf`; logs in `~/.local/share/rog-monitor` are readable |

## Privileged actions: the opt-in design (not implemented)

The only way for a Flatpak to reach `pkexec` and the root-owned helpers in
`/usr/local/libexec/rog-monitor` is to run them **on the host** with
`flatpak-spawn --host pkexec /usr/local/libexec/rog-monitor/<helper> ...`. That needs
`--talk-name=org.freedesktop.Flatpak`, which lets the app run *any* command on the host as
your user: it is a full sandbox escape, so it must stay out of the default manifest. A user
who wants it would opt in explicitly:

```bash
flatpak override --user --talk-name=org.freedesktop.Flatpak io.github.marshallgomez1103.RogMonitor
# undo:
flatpak override --user --reset io.github.marshallgomez1103.RogMonitor
```

**Today this override changes nothing**: the app does not use `flatpak-spawn` yet. Wiring
it needs code changes that were left out on purpose (they touch the privilege boundary):
`desktop/priv.js` `pkexecArgv()` and the Python `power_control` path would prefix
`flatpak-spawn --host` when `FLATPAK_ID` is set and the permission is present, and the
root-owned checks on `/usr/local/libexec/rog-monitor` would have to `stat` the host path
through `flatpak-spawn --host` because `/usr` inside the sandbox is the runtime. Until then,
install ROG Monitor on the host for control and use the Flatpak (or the Plasma widget) for
monitoring.

## App ID

`desktop/package.json` (electron-builder, AppImage) uses `org.rogmonitor.app`. A Flatpak ID
must be a reverse-DNS name that the publisher controls (Flathub verifies it), and nothing
shows that `rogmonitor.org` belongs to the project, so the Flatpak uses
`io.github.marshallgomez1103.RogMonitor` (the GitHub account). The `.desktop` file keeps
`StartupWMClass=rog-monitor`, the same window class `desktop/start.sh` passes, so the
taskbar can match the window; whether Plasma/GNOME match it on Wayland is not verified.

## Checks

* CI (`.github/workflows/ci.yml`): manifest JSON, `desktop-file-validate` and
  `appstreamcli validate --no-net` on the packaging files, plus the static tests.
* Locally: `appstreamcli validate --no-net packaging/flatpak/*.metainfo.xml` passes (with
  `--pedantic` it only notes that the ID has upper-case letters, which Flathub accepts).
* Not done: a `flatpak-builder` build, `flatpak-builder-lint`, and any run on real hardware.
