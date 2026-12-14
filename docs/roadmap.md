# ROG Monitor Roadmap

ROG Monitor aims to be the **safe, beautiful "Armoury Crate for Linux"**: a single
control center for laptop thermals, power, fans, lighting and a gaming overlay —
with no telemetry, no automatic dangerous changes, and a recovery path for every
privileged action. It should stay useful even when a machine is only partially
supported: unsupported write controls degrade to read-only instead of guessing.

## Where we stand vs. the Linux competition

ROG Monitor already overlaps — in one polished app — with tools that are usually
separate:

| Area | Typical Linux tool(s) | ROG Monitor today |
| --- | --- | --- |
| System monitoring | Mission Center, Resources, btop | Full dashboard, history, per-core grid |
| Fan curves | CoolerControl | Per-profile 8-point curves + RPM cap + calibration |
| Power / undervolt / OC | LACT, CoreCtrl, TuxClocker, ryzenadj | Power Center: PL1/PL2/Dynamic Boost/thermal, double-clamp |
| RGB | OpenRGB, asusctl, Polychromatic | Aura grid + music mode by zones / rainbow (+ Redragon planned) |
| Gaming overlay | MangoHud | Click-through overlay, 3 skins, row order, live preview; FPS via MangoHud |
| Thermal automation | (mostly DIY scripts) | **Smart guardian** (Protection / Gaming) — unique |

The differentiator is the **combination + safety + UX**: everything in one place,
English-first public docs and an 8-language UI, with a guardian nobody else ships.

## Current (done) — through v24

* [x] Unified CPU/GPU smart guardian with separate thermal ceilings.
* [x] Guardian modes: **Protection** and **Gaming** (fans-only, no throttling). *(v14)*
* [x] Guardian Gaming: **configurable fan cap** (default = measured max). *(v15)*
* [x] Per-profile fan caps that actually persist independently. *(v15 — bug fix)*
* [x] Autostart minimized without stealing performance (backend frozen until shown). *(v14)*
* [x] Packaging: one-line install / disable / uninstall + in-app maintenance wizard;
  everything in a single folder. *(v14–v15)*
* [x] Profile no longer drifts by power source (auto-switch is opt-in). *(v14)*
* [x] Overlay redesign: thin single-row top-center layout, theme-aware. *(v15)*
* [x] Full UI internationalization across all 8 languages, incl. new events. *(v15)*
* [x] **Competitive, multilingual in-app roadmap** (8 languages), aligned to the phases
  below; timeline titles aligned in one column. *(v16)*
* [x] Safe recovery commands for TTY sessions (`rog-monitor-safe-mode.sh`).
* [x] Advanced documentation panel with vendor/component/model search.
* [x] **Battery health panel**: wear / health %, charge cycles, current vs design
  capacity, live charge / watts. *(v18)*
* [x] **Disk health panel**: live usage, temperature, model, filesystem and read/write
  I/O rates, plus on-demand **SMART** (power-on hours, cycles, SSD wear, reallocated
  sectors) via a single `pkexec .../rog-ctl.sh smart-json` call (validated device, root-owned helper). *(v18)*
* [x] **Hardware diagnostics hub**: one place with CPU/GPU/iGPU/battery/fans/motherboard
  info cards plus interactive **keyboard, speaker and display** tests. *(v18)*
* [x] **Battery charge limit** in the UI (20-100 %, `rog-ctl.sh battery-limit`), persisted
  across reboot and resume; shown next to the wear / health panel. *(shipped between v20 and v21)*
* [x] **Clickable, categorized events** with a per-type explanation modal in all 8
  languages. *(v18)*
* [x] Benchmark detail fully internationalized; benchmark / event exports now generated
  in the active language; process "per-core" column neon fixed. *(v18)*
* [x] **Privileged-command transparency**: Help → System Commands lists every
  `pkexec` command with the literal command + what it does + why it needs root, in all
  8 languages; the literal command also shows in the Power confirm and SMART panel. *(v19)*
* [x] **AppImage packaging** via electron-builder (`npm run dist`), Python backend
  bundled as resources. *(v19 — Flatpak is P2 below)*
* [x] **CI i18n validation** (`scripts/validate-i18n.mjs`) + **`TRANSLATING.md`**
  contributor guide. *(v19)*
* [x] Diagnostics hub open bug fixed (global `_t` collision with roadmap.js); dashboard
  bottom-left dead space rebalanced. *(v19)*
* [x] **Public README media**: screenshots plus short GIF demo are in place. *(v20)*
* [x] **Public roadmap cleanup**: v19 restored in the timeline, the launch checklist
  retired from the pending list, and Flatpak moved to the longer-horizon packaging track. *(v20)*
* [x] **i18n long-tail polish**: history-chart hover text, fan-curve generated labels,
  and Power Center Guardian labels now follow the active UI language. *(v20)*
* [x] **Visual audit pass** of every view and dialog (dark and light, 1600×1000 and
  1280×800): aligned dialog buttons, one-row top bar at 1280 px and the last untranslated
  benchmark / toast strings fixed for every theme. *(Unreleased)*

* [x] **v21 — hardening release** (full audit, 90 checkpoints): root only runs root-owned
  copies (`/usr/local/libexec/rog-monitor`, ADR-0001), validated power/fan inputs, hardened
  systemd units, complete uninstall + `docs/RECOVERY.md`, NDJSON contract `schema: 1` with
  contract tests, NVML instead of `nvidia-smi` per tick, dGPU no longer woken by the monitor,
  TUI "gallery" scroll bug fixed, unified events (cooldown / hysteresis / dedup), Guardian
  simulation mode + safe restore, reproducible benchmarks, SMART cache, CI with 160+ tests and
  an Electron E2E smoke. *(v21)*

* [x] **CoolerControl-level fans** (closed in v22, no new code): each fan has its own
  8-point curve per profile and its own sensor (CPU fan: package; GPU fan: dGPU, and the
  CPU from 88 °C; mid and extra fans: the hotter of the two), read at a smoothed mean with
  up-at-once / down-after-hold hysteresis, plus the rpm cap and the measured calibration.

## Done — v24.0.0 (unreleased)

Not published yet. The work after 22.0.0 (never released as 23) ships as 24.0.0; the
items marked *partial* below say what is still missing.

* [x] **TUI on macOS** (read-only, no root): CPU total and per core, RAM, swap, load,
  uptime, local volumes, network, battery (charge, watts, cycles, health), processes and
  GPU usage through `libSystem` and IOKit. Temperatures, fan RPM and CPU watts are shown as
  not exposed. CI: `tui-macos` (real calls on `macos-latest`) and `tauri-macos` (the Tauri
  shell compiles on macOS).
* [x] **TUI on Windows** (read-only): WinAPI readers, NVML, optional LibreHardwareMonitor
  for temperatures, watts and fan RPM; CI job on `windows-latest`.
* [x] TUI on other Linux machines: NVMe/SATA temperatures, CPU temperature fallbacks, AMD
  GPU fixes and more filesystems; Fedora and Arch CI containers.
* [x] Tauri 2 desktop shell as an opt-in preview with the same renderer and backend.
* [x] A polkit policy for the root-owned helpers.

## Done — v22.0.0

Released as 22.0.0. Everything below is covered by tests. Items that touch the privileged
side (fans / power) are tested with fakes and a real thermal run, and only take effect on a
machine after reinstalling with `install-system.sh` (needs root, run by the owner); the
bump of `VERSION` makes the app ask for it.

* [x] CPU card shows **usage %** next to the temperature; per-process load shown as **cores
  used** (2.35) instead of a confusing "235 %".
* [x] History "usage" mode: CPU % and GPU % on a fixed 0-100 axis, **RAM and swap in GiB on a
  0..total axis**, "no swap" label when there is none.
* [x] **RAM, swap and disk-full alerts**: the RAM / Disk event filters finally have producers.
* [x] Disk panel shows IOPS and % busy.
* [x] **History chart editor**: reorder charts with SVG arrows, a drag handle or the keyboard,
  hide / show each one; Escape closes the editor and gives the focus back.
* [x] **NO DATA states**: if the backend stops sending samples the app shows "NO DATA · N s"
  after 6 s and dims the panels (the overlay too); a value that cannot be read shows N/A
  instead of a fake 0.
* [x] **Benchmarks history**: cards are no longer clipped and the list scrolls; EXPAND is
  readable and deleting a run offers **Undo** in a toast.
* [x] The three process tables (CPU, RAM, all processes) share one look and one sort model:
  identical numerics whichever column is sorted, with `aria-sort` for screen readers.
* [x] **Reactive fans in all three profiles** (quiet, balanced, performance): a firmware-bug
  watchdog from 3000 rpm compares each fan with the curve for the hottest sensor, fan curves
  start at 50 °C, and quiet now applies its PL1/PL2. *(needs `install-system.sh`)*
* [x] **Fans that stay stuck high after the machine cools down** are detected and the profile
  curves are re-applied (each fan vs its own curve, calibrated RPM, 60 s hold).
* [x] Per-profile power limits are retried when the firmware answers "busy" right after a
  profile switch (they almost never applied before).
* [x] **Robustness**: a failing reader no longer drops the whole tick; unreadable RAM, uptime,
  network, throttle counters and AC state are `null` (shown as N/A) instead of a made-up 0;
  a NaN reading no longer poisons benchmark results.
* [x] **Battery energy**: `charge_*` values in µAh are no longer reported as Wh.
* [x] **Coverage in CI**: Python must stay at or above 80 % (measured about 95 %) and Node
  at or above 90 % of lines.
* [x] Electron updated to **Electron 44** (e2e 31/31 on it).
* [x] App with the window open: ~30-60 % → ~11-19 % CPU (animations stepped); exact 1.00 s
  sampling cadence; atomic config writes; TUI no longer spins without a terminal.

## P1 — DIFFERENTIATORS (what nobody else bundles)

The standout features that make ROG Monitor unique.

* [~] **Customizable overlay** — *partial*. **Done:** opt-in click-through overlay, monitor
  picker, 7 anchor positions plus an X/Y offset from the anchor (numeric fields bounded to what
  fits on the chosen monitor, clamped on screen by the window geometry), sizes S/M/L/XL, 3 skins
  (Classic = the MangoHud-style panel, Plain = no panel with a black glyph outline, Compact row;
  square corners, same colours, contrast checked), row order (up/down buttons, keyboard
  accessible), a live preview in the editor (the same card component, live or sample values),
  and each reading on its own: CPU/GPU usage, temperature, watts and clock, RAM, VRAM, FPS and
  its 1% low (via the MangoHud log; the 1% low is off by default), fans, disk read/write and
  battery % / W. No extra timer or IPC per tick.
  **Done (unreleased):** placement by dragging the overlay on a small map of the monitor in
  the editor (or clicking where it should go, or the arrow keys; Shift moves in big steps),
  in Electron and Tauri. **Missing:** game mode does not mirror the row
  order, disk, battery or the 1% low (MangoHud has no equivalent we can drive safely), and a real test on
  KDE Wayland over a fullscreen game (not verified yet — native Wayland ignores positioning;
  the XWayland compatibility mode honours it, see ADR-0007). Must stay lightweight.
* [~] **Serious benchmarks** — *partial*. **Done (v21):** reproducible CPU and local-GPU
  load tests with recorded conditions, warm-up, repetitions, p50 / p95 / p99, throughput,
  throttle events, fan-cap verdict and export. **Done (unreleased):** a clear per-run verdict
  (stable / throttling / headroom) with the reasons and numbers that decided it, and the
  CPU int / float / bulk split reported per P-core / E-core (pinned workers), in the app and
  the terminal report. **Done (unreleased):** an honest AVX measurement with native code: a
  small C kernel (`native/vec_fma.c`, fp32 FMA chains) built once with the system C compiler
  runs scalar, AVX2 + FMA and AVX-512 (when the CPU has them) per core group, in GFLOP/s per
  thread; without a compiler or on a non-x86 CPU it says why instead of guessing. The Tauri
  app now runs the per-type split too. **Done (unreleased):** a GPU stress by path tracing in
  Vulkan (`native/vk_pathtrace.c` + `pathtrace.comp`): about 40 000 triangles with their BVH
  built on the CPU (binned SAH), 1920×1080, 4 bounces per path, measured in paths per second
  with a throughput-drop verdict. The BVH is walked in software in a compute shader, so it runs
  on any Vulkan 1.0 GPU without RT cores; it needs only a C compiler and the GPU's Vulkan
  driver, and falls back to the demo tools (and says why) when it cannot run. **Missing:**
  trying it on real NVIDIA, AMD and Intel GPUs (CI renders it on a software Vulkan device), and
  an optional RT-core path (ray query) when the GPU has them — do **not** assume RTX.
* [~] **Single privileged helper** — *partial*. **Done (v21):** one root-owned entry point
  (`rog-ctl.sh`) with validated arguments and an allowlist in the app. **Done (v23):** a polkit
  policy (`polkit/org.rogmonitor.helpers.policy`) for the exact root-owned helpers, so the
  administrator password is asked once and kept for a few minutes in the active session
  (`auth_admin_keep`; never for remote or inactive sessions; fan calibration keeps the
  default prompt). **Done (v24):** a resident helper (`scripts/rog-helperd.py`, started by
  `rog-monitor-helper.socket`) that runs `rog-ctl.sh`, `apply-power-control.sh` and
  `apply-gpu-clocks.sh` as one root process instead of one pkexec process per action. It asks
  polkit about the *calling* process (`pkcheck` with its pid, start time and uid) with the same
  action ids and `program` detail as pkexec, so `auth_admin_keep` and the passwordless rule
  behave as before; the app, Tauri and the TUI use it and fall back to pkexec when it is not
  installed. Fans (`fans-restart`), fan calibration, asusd setup and safe mode stay on pkexec.
  **Missing:** a test on a real install, and the polkit policy on Fedora Atomic (read-only
  `/usr`): there the helper uses pkexec's generic action, so the password is asked every
  time unless the passwordless rule is on.

## P2 — REACH (more hardware, more depth)

Mostly done (owner's call, Dec 2026): what is left is listed in each item.

* [~] **AMD**: CPU via ryzenadj / RAPL, CoreCtrl-style amdgpu, more ASUS SKUs, and a
  generic read-only fallback. *partial* — **Done (read-only):** CPU package power via RAPL on
  AMD (the zone is `intel-rapl:N` on Zen; `amd-rapl:N` accepted too; `energy_uj` is root-only
  since kernel 5.10, so the app shows "root" otherwise), amdgpu hwmon read paths, and the generic
  `platform_profile` shown on non-ASUS machines. CoreCtrl-style amdgpu control: the power
  limit (inside `power1_cap_min..max` from the driver) and the `auto`/`low`/`high` performance
  level, in the Power Center GPU tab and TUI settings, through `rog-ctl.sh amdgpu`
  (`scripts/rog-amdgpu.sh`, root, password); the kernel resets both on reboot.
  **Missing:** ryzenadj CPU limits, amdgpu clock/voltage curves, validation on a real AMD
  laptop, more ASUS SKUs.
* [~] **Packaging — Flatpak** — *partial*. **Done:** the manifest (`packaging/flatpak/`,
  freedesktop 25.08 + Electron base app, pinned sources), `.desktop` and AppStream metainfo
  validated in CI, a real `flatpak-builder` build in CI (`.github/workflows/flatpak.yml`) with
  `packaging/flatpak/smoke.sh` run inside the sandbox and the desktop app started under Xvfb,
  a downloadable `.flatpak` bundle, an opt-in host bridge (`flatpak override
  --talk-name=org.freedesktop.Flatpak`) that runs the privileged helpers, the power profile
  and the GPU mode on the host with the same root-owned helper check
  (`docs/FLATPAK.md`), built with Flathub's `org.flatpak.Builder` and its linter run in CI
  (report only). **Missing:** a test on ASUS hardware, Aura/RGB through the bridge, and a
  clean `flatpak-builder-lint` report.
* [~] **Disk depth** — *partial*. **Done (Unreleased):** temperature of every disk (NVMe
  via hwmon, SATA via `drivetemp`, otherwise the SMART-cache value with its age), last and
  next periodic TRIM (`systemctl show fstrim.timer`, no root; cached 10 min) plus continuous
  TRIM (`discard` mount option), and the last SMART self-test result from the cached
  `smartctl` JSON (shown at its power-on hour: smartctl gives no wall-clock date), in the
  disks panel and the TUI; "Show in folder" from the treemap (opens the system file manager
  on the item, read-only); per-disk temperature history in the 24 h view (SQLite, one row per
  disk per minute); and predictive-failure alerts from the cached SMART (spare blocks, wear,
  reallocated, pending or unreadable sectors, critical-warning bits), shown in the disks
  panel and raised once per episode as a desktop alert. **Missing:** starting SMART
  self-tests from the app (needs a new root action in `rog-ctl.sh`; the panel shows the
  `sudo smartctl -t short` command instead). Live read-only stats + on-demand SMART shipped
  in v18. **Also done:** an
  on-demand, read-only disk space view (WizTree-like squarified treemap with drill-down,
  largest files and per-extension totals) from the Disks panel; the scan runs in a
  separate process.
* [~] **System provenance / anti-scam report** — *partial*. **Done (Unreleased):** a
  **My System Info** view (app: System → My system; TUI: `s`) with DMI manufacturer, model
  and BIOS, an OS-install estimate (root filesystem birth time, `/etc/machine-id`,
  `/var/log/installer`, first line of the package-manager log), uptime, journal boot count
  (only when the journal is readable without root), disk power-on hours and power cycles
  from the SMART cache, and battery cycles, wear and manufacture date. Every field shows its
  source and confidence (`hardware-reported`, `kernel-estimated`, or `not exposed`); CPU and
  GPU lifetime hours are shown as not exposed because Linux has no such counter.
  **Missing:** fan/runtime counters (none exposed in sysfs on the tested paths),
  peripherals, serial numbers (need root) and an exportable report.
* [~] **Driver manager**: detect installed GPU/Wi-Fi/chipset drivers and their versions,
  flag outdated ones, and offer safe updates (NVIDIA/Mesa/firmware) via the distro's
  package manager — read-only inventory first, guided updates with a recovery path.
  *partial* — **Done (read-only inventory):** kernel, GPU (NVIDIA kernel module vs user-space
  library, amdgpu/i915/xe + Mesa package), Wi-Fi/Bluetooth/Ethernet drivers (Wi-Fi firmware via
  `ethtool -i`), every PCI device with its bound driver and pci.ids name, ASUS modules and asusd
  version; distro family detection (Arch/Omarchy, Fedora, Fedora Atomic, Debian/Ubuntu,
  openSUSE) with the update command to copy (the app never runs it). "Outdated" only where an
  offline check is honest (NVIDIA module/library mismatch, running kernel's modules removed).
  App modal (SYSTEM > DRIVERS) and TUI view (`d`). **Missing:** latest-version checks (need
  network), missing-firmware messages (root-only dmesg), guided updates with a recovery path.
* [ ] **Smarter, space-aware layout**: auto-fill empty areas (e.g. the gap left when the
  Lighting block is short) without giving up the two columns. A packed grid of equal tracks
  was tried and removed: it broke the long panels (History, Lighting at the bottom, big
  fans and System) into small boxes, so the two-column dashboard is back.
  **Missing:** picking a card's width by hand, charts that grow into spare height (at
  2560×1440 the board ends at ~820 px and the rest of the window stays empty), and a check
  with real hardware data (only Xvfb with empty sensors so far).
* [~] **Full RGB** — *partial*. **Done (unreleased):** music mode by zones (log-spaced
  FFT bands, bass left to treble right, smoothing and peak hold, one zone written per
  slot so the keyboard gets the same command rate as before), a rainbow option (hues
  spread across zones, drifting slowly and kicked by the beat) and a sensitivity
  setting, with a square-cell zone preview in the Lighting panel (Electron and the Tauri
  shell, `desktop/src-tauri/src/music_zones.rs`). Zones are used only
  when asusd reports Key1..Key4 (`SupportedBasicZones`) and `asusctl` accepts `--zone`;
  otherwise music mode stays single-zone with a "not supported on this keyboard" note.
  **Missing:** a test on real 4-zone hardware (only fakes so far), per-key keyboards
  (asusd exposes no zones for them here), an OpenRGB bridge for non-ASUS peripherals,
  and AniMe Matrix where present. **Redragon** stays BLOCKED until a Windows USB capture
  (Sinowealth family, documented brick risk) — never send blind commands.

## P3 — ECOSYSTEM (community and long term)

Next up after P2.

* [~] **Persistent history** — *partial*. **Done:** one row per minute in SQLite (WAL,
  single writer with a lock file, retention 30 days by default, corrupt-file recovery),
  a **Long-term** modal in the app (24 h / 7 d / 30 d charts, CSV export, on/off and
  retention) and a 24 h view in the TUI (`l`). **Missing:** Prometheus/Grafana exporter:
  not done.
* [ ] **Crowdsourced device profiles**: community `device_profiles.json` plus a simple
  web to share calibrated profiles.
* [~] **Plasma widget**, an accessibility pass, and broader OEM support — *partial*.
  **Done:** a Plasma 6 widget (`packaging/plasma/`: CPU/GPU temperature and usage plus the
  profile, read from `rog-monitor --json-summary`), an accessibility pass on the desktop
  app (named controls, labelled dialogs, focus kept inside modals, state not shown by colour
  alone) and, read-only, the generic `/sys/firmware/acpi/platform_profile` (current profile,
  `platform_profile_choices` and the kernel provider name) shown in the app and the TUI as
  "Platform profile" when the ASUS interface is missing. **Missing:** changing the profile
  (needs root and the single privileged helper), testing the widget in a real Plasma session,
  and broader OEM support tested on real hardware (Lenovo Legion, HP Omen, Acer Predator, MSI).
* [~] **macOS** — *partial*. **Done:** a read-only TUI on macOS (CPU total and per core, RAM,
  swap, volumes, network, battery with cycles and health, processes and GPU usage, no root)
  and the Tauri shell compiles on macOS in CI. **Missing:** temperatures, fans and watts
  (macOS only gives them with root through `powermetrics` or the private SMC), a tested and
  packaged macOS desktop app, and testing on a real Mac.
* [ ] **Windows app**: a companion build for Windows to control the same machine
  (power / fans / RGB / overlay) where the vendor tools are heavy or intrusive —
  reusing the Python sensor core and the desktop UI, with a Windows-native privileged
  helper in place of `pkexec`. Linux stays the focus; this is a long-term direction.
  **Started (Unreleased):** CI builds an unsigned, read-only Tauri app for Windows (NSIS
  installer + `.exe`, needs Python 3 on `PATH`); no controls yet.

## Permanent Safety Rules

* Never change GPU mode automatically from boot, udev, AC/battery events or background services.
* Never raise a value above firmware-reported min/max.
* Never apply GPU core/memory offsets from the smart guardian.
* Prefer read-only behavior over unsupported writes.
* Every privileged helper must have a documented recovery path.
