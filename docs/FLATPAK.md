# Flatpak (monitoring only)

`packaging/flatpak/` holds a Flatpak manifest that packages the **desktop app (Electron)**
and the **terminal monitor (TUI)** as `io.github.marshallgomez1103.RogMonitor`.

**Status: built in CI, not tested on an ASUS laptop yet.** `.github/workflows/flatpak.yml`
runs `flatpak-builder` on the manifest, installs the result and runs
`packaging/flatpak/smoke.sh` inside the sandbox (JSON snapshot, JSON summary, one TUI frame,
the installed files, the shared config link, the permissions), starts the desktop app under
Xvfb, and uploads a `.flatpak` bundle as a build artifact. Nobody has used it on real ASUS
hardware yet, so expect fixes after the first real run.

By default the Flatpak **only monitors**. Anything that changes the machine (power limits,
fan curves and calibration, GPU mode, Aura lighting, the thermal guardian, the root-side
services) needs the normal host install (`scripts/install-system.sh`); inside the sandbox
those controls fail with "needs root / not exposed" instead of doing anything. With that host
install in place, a user can opt in to running them from the Flatpak too (see
[Privileged actions](#privileged-actions-the-opt-in-host-bridge)).

## Build and run

```bash
# once: runtime, SDK, the Electron base (all 25.08) and Flathub's builder
flatpak install --user flathub org.freedesktop.Platform//25.08 org.freedesktop.Sdk//25.08 \
    org.electronjs.Electron2.BaseApp//25.08 org.flatpak.Builder

# from the repository root (CI runs exactly this; an old distro flatpak-builder,
# like Ubuntu 24.04's, can fail the AppStream step)
flatpak run org.flatpak.Builder --user --install --install-deps-from=flathub --force-clean build-dir \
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
| Active power profile | **only with the opt-in host bridge** (otherwise —) | `busctl` is not in the runtime and `/sys/firmware/acpi/platform_profile` is not shared; with the bridge, `busctl` runs on the host |
| Process list and closing processes | **sandbox only** | Flatpak gives the app its own PID namespace, so `/proc` lists only its own processes |
| Disk usage per mount | partial | the sandbox sees its own mounts; `/sys/block` and `/proc/diskstats` are fine |
| SMART | only with the opt-in host bridge | needs root: `pkexec` + the host helper |
| GPU mode | only with the opt-in host bridge | `supergfxctl` is a host tool |
| Aura / RGB | no | `asusctl` and the asusd D-Bus calls are not routed through the bridge yet |
| Power Center, fan curves, calibration, guardian, safe mode | only with the opt-in host bridge | `pkexec` + the host helpers and `systemd` units from the host install |
| Autostart toggle | no | it writes `~/.config/autostart`, which is not exposed (the Background portal is not used yet) |
| Maintenance (update / reinstall / uninstall) | no | use `flatpak update` / `flatpak uninstall` |
| MangoHud FPS | partial | the app cannot write `~/.config/MangoHud/MangoHud.conf`; logs in `~/.local/share/rog-monitor` are readable |

## Privileged actions: the opt-in host bridge

The only way for a Flatpak to reach `pkexec` and the root-owned helpers in
`/usr/local/libexec/rog-monitor` is to run them **on the host** with
`flatpak-spawn --host`. That needs `--talk-name=org.freedesktop.Flatpak`, which lets the app
run *any* command on the host as your user: it is a full sandbox escape, so it stays out of
the default manifest. A user who already has the host install and wants the controls in the
Flatpak opts in explicitly:

```bash
flatpak override --user --talk-name=org.freedesktop.Flatpak io.github.marshallgomez1103.RogMonitor
# undo:
flatpak override --user --reset io.github.marshallgomez1103.RogMonitor
```

What changes with the override (`desktop/flatpak-host.js` and `src/rog_monitor/flatpak_host.py`,
same rules in both):

* The app reads `/.flatpak-info` and turns the bridge on only when `FLATPAK_ID` is set and
  `[Session Bus Policy]` grants `org.freedesktop.Flatpak` `talk` (or `own`).
* `pkexec` + helper, `busctl` (power profile) and `supergfxctl` (GPU mode) are started as
  `/usr/bin/flatpak-spawn --host <command> ...`. polkit still asks for your password on the
  host, exactly as with a host install.
* The privilege check does not change, it only looks in the right place: the helper must
  exist on the **host**, its `VERSION` must match the app, and it and its folder must be
  root-owned and not writable by others. The check reads the host files with fixed
  `test`, `cat` and `stat` commands through `flatpak-spawn --host`, because `/usr` inside the
  sandbox is the runtime.
* The power profile shows (and can be changed) because `busctl` runs on the host.

Without the override nothing changes: the commands run inside the sandbox and fail as before.
The bridge does not widen what the override already allows; it only uses it. It is tested
with fake hosts (`tests/test_flatpak_host.py`, `desktop/test/flatpak-host.test.js`), not on a
real machine yet.

## App ID

`desktop/package.json` (electron-builder, AppImage) uses `org.rogmonitor.app`. A Flatpak ID
must be a reverse-DNS name that the publisher controls (Flathub verifies it), and nothing
shows that `rogmonitor.org` belongs to the project, so the Flatpak uses
`io.github.marshallgomez1103.RogMonitor` (the GitHub account). The `.desktop` file keeps
`StartupWMClass=rog-monitor`, the same window class `desktop/start.sh` passes, so the
taskbar can match the window; whether Plasma/GNOME match it on Wayland is not verified.

## Checks

* CI (`.github/workflows/ci.yml`): manifest JSON, `desktop-file-validate` and
  `appstreamcli validate --no-net` on the packaging files, plus the static tests and
  `smoke.sh` against a fake `flatpak` that installs the app with the manifest's own
  build-commands.
* CI (`.github/workflows/flatpak.yml`): the real `flatpak-builder` build, `smoke.sh` on the
  installed app, the desktop app under Xvfb, and the `.flatpak` bundle as an artifact.
* Locally: `appstreamcli validate --no-net packaging/flatpak/*.metainfo.xml` passes (with
  `--pedantic` it only notes that the ID has upper-case letters, which Flathub accepts).
* Not done: `flatpak-builder-lint`, and any run on real hardware (sensors, NVML, the
  overlay over a full-screen game, the host bridge with a real polkit prompt).
