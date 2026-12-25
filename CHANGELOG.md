# Changelog

## 24.0.0 — unreleased

The TUI now also runs read-only on **macOS** (and Windows), plus everything built after
22.0.0. Several items are partial and say what is missing (overlay, benchmarks, Full RGB,
Flatpak, Plasma widget, Tauri shell); see `docs/roadmap.md`.

### Security
- Security / UX: a resident root helper. `rog-helperd.py`, started on demand by a systemd socket (`rog-monitor-helper.socket`) and stopped after two idle minutes, runs `rog-ctl.sh`, `apply-power-control.sh` and `apply-gpu-clocks.sh` as one process instead of starting `pkexec` for every action. Each request is checked with polkit for the process that sent it (`pkcheck` with its pid, start time and uid, the same action ids as `pkexec`), so the password prompt, the few minutes it is remembered and the optional passwordless rule work as before. Only those three root-owned helpers from `/usr/local/libexec/rog-monitor/` run, with their arguments as a list. Electron, Tauri and the TUI use it and fall back to `pkexec` when it is not installed; fans, fan calibration, asusd setup and safe mode stay on `pkexec`. Run `sudo bash scripts/install-system.sh` again to install it; safe-mode uninstall removes it. See `SECURITY.md`.
- Dependencies: Electron 45.7.0 (was 44.7.0; also in the Flatpak manifest), electron-builder 26.18.0, Pygments 2.21.0 and markdown-it-py 4.3.0 (lock file and Flatpak wheels). `npm audit --omit=dev` reports nothing; the only advisory left is a moderate one in `glob` inside electron-builder's build-time tree, whose suggested fix is a downgrade to electron-builder 24, so it stays. Unit tests 684/684 and the e2e smoke 48/48 pass on Electron 45.
- Security / UX: opt-in passwordless helpers. `sudo bash scripts/install-system.sh --passwordless` (or yes to its one question, default No) adds you to a new `rog-monitor` group and installs `/etc/polkit-1/rules.d/49-rog-monitor.rules`, so power limits, GPU clock offsets and `rog-ctl.sh` system settings stop asking for the password in the local active session. Through `rog-ctl.sh` that also covers reapplying the saved fan curves, the thermal guardian (on/off, mode, limits), the battery charge limit and SMART reads. asusd setup, safe mode and fan calibration still ask. `--no-passwordless` and safe-mode uninstall remove the rule. To turn it on, run `sudo bash scripts/install-system.sh --passwordless` once.
- Security / UX: a polkit policy (`polkit/org.rogmonitor.helpers.policy`) for the exact root-owned helpers in `/usr/local/libexec/rog-monitor/`. The administrator password is still required, but polkit keeps it for a few minutes in the active local session, so applying several settings in a row asks once. Remote and inactive sessions get no shortcut, fan calibration keeps the default prompt, and on Fedora Atomic (read-only `/usr`) the installer skips it. Run `sudo bash scripts/install-system.sh` again to install it; safe-mode uninstall removes it.
- macOS: the readers never write, never ask for root and never call `sudo` or
  `powermetrics`; `ioreg` and `ps` are run by absolute path with no shell.

### Added
- The app opens straight on the Summary: the previous layout no longer shows for a moment while it loads.
- Processor and graphics names are short ("Intel Core i7-13650HX", "RTX 4060 Laptop", "Intel UHD Graphics") in the app, the terminal app and `--json`.
- The window, the tray, the system dialogs and the menu entry are named Rog-Monitor. Settings stay in the same folder.
- The power profiles are called Silent, Balanced and Performance, and the menu is no longer in capitals.
- **Memory and graphics pages**: the programs that use the RAM and the video memory, grouped by program. It is read only while the page is open, and never wakes a sleeping card.
- **CPU, Memory, Network and Battery**: running processes and threads, open files, thermal ceiling, committed memory, zram, the installed memory modules, and the Wi-Fi link speed and signal. A row the computer has no source for is not listed.
- **Graphics pages**: Vulkan and OpenGL versions, architecture, maximum clocks, power state and, where the card publishes them, video BIOS, PCI Express link and hours under load. An integrated Intel card shows the shared memory and the engines used by your programs.
- **Disk usage**: "Other" can be opened to see what it groups, with the same actions as the map. Disks are named by their model, "Scan again" repeats what was scanned, and a disk that is no longer mounted says so.
- **Lighting**: Breathing applies on keyboards whose tool requires a second colour, Off only turns the lights off, a colour chosen while the music plays shows at once, sensitivity goes down to 10 %, and a refused mode is named, with the tool's message under Details.
- **Disk usage**: every disk is scanned in turn and shown side by side, with the largest folders of all of them. Files and folders can be selected and moved to the trash after one question; what is removed outside the app leaves the page by itself.
- **Lighting**: mode, colour, devices and saved profiles on one page, with live frequency bars. The band, sensitivity, rainbow and zones change while the music plays.
- Sidebar: each row has a name and one reading, disks are named by their model, network speeds read as on the Network page, and the theme button shows a palette. Long disk names are no longer cut.
- **Events** lists alerts, programs that closed suddenly and forced power-offs together, under five tabs. The chosen close shows the five minutes before it (temperatures, graphics power, RAM and VRAM), its log and a `.zip` export without your user name, computer name, folders or command arguments. "Collect last 5 min" keeps the current minutes.
- **Thermal**, **Battery** and **Power** start with their main figures in large numbers. Thermal draws one bar per sensor; Battery keeps its charge and watts per minute, so its graphs cover the last 24 hours; Power lists the processes with the highest estimated demand.
- **Servers**: three cards per row with CPU and RAM bars and the state in words, and "Add server" from the desktop app. Checking the fingerprint of a new server stays in the terminal.
- Every window of the menu (Settings, Overlay, Power, Alerts, Long-term history, Diagnostics, Language, System commands, Maintenance, About) has the design of the rest of the app, and says what to do when something cannot be read.
- One line installs or updates the app on Linux (`get.sh`), also on a computer without Python: it adds what is missing, keeps the previous version if an update fails, and asks before the optional system step. Tested in clean Ubuntu, Debian, Fedora and Arch containers.
- **Events**, **Lighting**, **Benchmarks**, **Servers** and **Disk usage** open as pages with the design of the rest of the app, no longer as the previous dashboard or as dialogs. Leaving Servers closes its connections; leaving Disk usage cancels a running scan.
- System Info: each fact takes one line, what cannot be read is named once at the end of its card, "Show sources" tells where each value comes from, and the long device list starts with the main ones.
- Fans: the temperature and speed of each point of the curve are centered under their titles.
- Power: "Plugged in" instead of an empty value on the charger, and the graph names its colors. Closing a process no longer opens a message; a failure still does.
- Charts: move the cursor over any chart to read the value and how long ago it was. In Summary each chart has its own color, its number is larger, and the temperature and power axes follow the readings.
- Readable text in the three themes: secondary text, colored numbers and the axis of the fan curve reach a contrast of 4.5 to 1, and a test keeps it that way.
- Six new pages in the desktop app, in the same design as Summary: **Thermal** (every sensor and a 15 minute graph), **Battery** (charge, wear and charge limit), **Power** (watts and active profile), **Processes** (list or tree, end a process), **Startup & Services** (system and user services and startup apps, read only) and **System Info** (hardware, drivers and versions). A value that cannot be read shows "—"; a page that cannot be read says so, and Processes, Startup & Services and System Info offer to try again.
- Any graphics card, alone or two together: Intel, AMD and NVIDIA each get their own page with their own readings. AMD and Intel Arc cards are covered by tests, not yet by a run on real hardware.
- Settings: a gear button in the top bar opens the settings at once, with startup and close first. The close button can quit, minimize, go to the tray or ask; without a tray the window minimizes instead of disappearing. Startup can be off, in the background or with the window open; an existing startup entry keeps working as before.
- Fans: the bar shows the fan's measured range and the line marks your limit, with the same values in Summary, the sidebar and the fan pages; Summary shows the line without a caption. A fan that was never measured says so and offers to measure it.
- Fleet, sprint 5: the desktop app (Electron and Tauri) has a **Servers** page: every server as a card with state, CPU, RAM, fullest disk, temperature, load, uptime and alarms; click one for its disks and top processes, with Retry and Silence on each card. It runs `monitor --fleet-json` only while the page is open and stops every SSH link when you leave it. Checking host keys stays in the terminal.
- Fleet, sprint 4: servers without Python 3.10+ now work in a basic mode: a small `sh` + `awk` script reads `/proc`, `df` and `ps` and sends CPU, RAM, load, uptime, disks, temperature and the top 8 processes by memory; nothing is copied to the server and the card says "basic mode". A benchmark test runs 50 servers at once at four times the real rate: all online in about 2 s, about 3% of one core for the client.
- Fleet, sprint 3: alarms per server. CPU, RAM, fullest disk, hottest sensor, load and minutes down, each with a fleet default and its own value or off per server (`--fleet-alarm ALIAS METRIC VALUE|off|default`). A value has to hold for 2 minutes, fires once per episode (desktop notification and a red ⚠ line on the card) and ends only 5 points below the threshold; a changed host key fires at once. `m` in the fleet view silences a server for 1 h, 8 h or until 9:00 tomorrow while its card keeps showing the alarm.
- Fleet, sprint 2: `monitor --fleet` shows every server as a card (state, CPU, RAM, fullest disk, hottest sensor, load, uptime) and Enter opens one (disks and top processes); `a` on a new server shows its SHA256 fingerprint to compare and `y` accepts it, `r` tries again, Esc/space/right click go back. `--fleet-add ALIAS USER@HOST[:PORT] [--fleet-key PATH]`, `--fleet-list`, `--fleet-remove ALIAS` (also forgets its host key). The collector is this Rog-Monitor in one file, built locally without network and with the same bytes every time, copied to the server only when its SHA-256 differs (mode 0600, no root) and checked again before it runs; Python 3.10+ is needed on the server. At most 16 servers connect at once; a server that drops is retried with backoff. Tested against a real OpenSSH server.
- Fleet, sprint 1 (remote monitoring over SSH, read-only): the safe core in `src/rog_monitor/fleet.py`. The server list (`~/.config/rog-monitor/fleet.json`, mode 0600, no password field), the exact `ssh` command (keys only with `BatchMode=yes`, strict host keys against Rog-Monitor's own known_hosts, no forwarding, host after `--`, fixed remote command), what an `ssh` failure means (changed key, unknown key, no key on the server, no Python, network) and which ones are retried with 2 s to 5 min backoff, SHA256 fingerprints from `ssh-keyscan`, and the check of every line a server sends (1 MiB, finite JSON, schema 1, text cleaned of terminal escapes). Plan, spec and threat model: ADR-0008, `docs/fleet/spec.md`, `docs/fleet/security.md`. The fleet view comes in the next sprint.
- Windows desktop app (early, unsigned): the Tauri shell now builds on Windows. CI's new `tauri-windows` job makes an NSIS installer and the plain `rog-monitor.exe` (artifact `rog-monitor-windows`), checks the Python backend stream and that the window stays up. Linux-only parts (fan curves, the root helper, pkexec) are not compiled there; the fan module is left out as a whole (`src/fans_windows.rs` answers "not available on Windows") so the Linux fan code is unchanged. Needs Python 3 on `PATH`.
- TUI: the 24 h history screen (key `l` or a click on a graph) now uses the whole terminal, one tall chart per metric (two columns on wide terminals) with its min, average and maximum; very small terminals keep the compact table. Every detail screen says how to go back, and Space now leaves it too (as Esc, a right click or its own key do).
- TUI process view: `t` ends the selected process (SIGTERM) and `K` forces it (SIGKILL), each after a y/n question; another user's or a system process is reported as not permitted (no sudo), and PID 1 and the monitor itself are never touched. The selected row is a band with bold text instead of reverse video, and PID, RAM and the headers are brighter.
- Disks: early warning of failure. From the SMART reading the app already caches (no root), each disk gets a risk level: worn out, out of spare blocks, unreadable, pending or reallocated sectors, the NVMe critical-warning bits, or a failed health check. The disks panel shows it under the disk (amber for early signs, red for failure, with the reasons and a note when the reading is older than a day) and the app raises one desktop alert per episode. Electron and Tauri write the same new counters to the cache.
- Disks: temperature history per disk in the 24 h view, kept in the same SQLite history (one row per disk per minute, at most 16 disks; only live hwmon/drivetemp readings, never the cached SMART value).
- Disk space view: "Show in folder" next to the selected item opens the system file manager on it (Linux through the FileManager1 D-Bus call with an `xdg-open` fallback, `explorer /select` on Windows, `open -R` on macOS). Read-only, and only for paths inside the folder that was scanned.
- Flatpak, built for real: a new CI workflow runs `flatpak-builder` on `packaging/flatpak`, installs it and runs `packaging/flatpak/smoke.sh` inside the sandbox (JSON snapshot and summary, one TUI frame, the installed files, the shared config link, monitoring-only permissions), starts the desktop app under Xvfb and keeps a `.flatpak` bundle as the `rog-monitor-flatpak` artifact.
- Flatpak opt-in host bridge: after `flatpak override --user --talk-name=org.freedesktop.Flatpak io.github.marshallgomez1103.RogMonitor`, the Flatpak runs the privileged helpers, the power profile (`busctl`) and the GPU mode (`supergfxctl`) on the host through `flatpak-spawn --host`, and checks the root-owned helpers on the host with the same rule as a host install (present, same `VERSION`, root-owned, not writable by others). The power profile then shows inside the Flatpak. Without the override nothing changes. Not tested on real hardware yet (`docs/FLATPAK.md`).
- Benchmarks: a GPU stress by **path tracing in Vulkan** (`native/vk_pathtrace.c`, `pathtrace.comp`). About 40 000 triangles with a BVH built on the CPU (binned SAH), 1920×1080, 4 bounces per path; the compute shader walks the BVH in software, so it needs no RT cores and runs on any Vulkan 1.0 GPU. It reports paths per second and the verdict uses the throughput drop, like the CPU. Needs a C compiler and the GPU's Vulkan driver; without them, or on a software-only Vulkan device, it falls back to glmark2/vkmark/vkcube and says why. Not yet tried on real NVIDIA/AMD/Intel GPUs: CI renders it on Mesa's software Vulkan.
- AMD GPU control, CoreCtrl-style: the Power Center GPU tab and TUI settings (`c`) show each `amdgpu` card with its power limit (a slider inside the range the driver reports, plus a reset to the card's default) and its performance level (automatic, low or high). Changes go through `rog-ctl.sh amdgpu` (new root helper `rog-amdgpu.sh`, installed by `install-system.sh`), which checks the card, the range and the level again before it writes. The kernel resets both on reboot. Reading needs no root (`python3 -m rog_monitor.amdgpu_ctl --json`). Electron and Tauri.
- CPU benchmark, AVX measured for real: the per-type split adds scalar, AVX2 + FMA and AVX-512 columns (only the ones the CPU has) in GFLOP/s per thread, from a small C kernel (`src/rog_monitor/native/vec_fma.c`, fp32 FMA chains) that is built once with the system C compiler and kept in `~/.cache/rog-monitor/native/`. Without a C compiler, on a CPU that is not x86 or if the build fails, the app and the terminal say why instead of guessing. No root, nothing downloaded. The Tauri app now also runs the per-type split after the CPU benchmark, like Electron.
- Overlay editor: a small map of the chosen monitor with the overlay drawn as a box. Drag the box to place the overlay (a click on the map puts it there, arrow keys move it 10 px and 50 px with Shift); it stays on the monitor and the offset fields follow. Electron and Tauri (the Tauri shell now also sends the offset limits).
- TUI process view (`o`): every process, sorted by CPU or RAM (`s`), with relative bars, the command line next to the name and a detail pane (Enter: command line, user, state, threads, parent, start time, RAM and swap, read from `/proc`; Windows and macOS show name, CPU and RAM). It reuses the main loop's `/proc` pass, so it costs no extra walk. When the Processes panel has no room on the main screen, a *Top CPU* line in System stands in for it, so "Processes: shown" always shows something.
- TUI mouse, like btop: a click on a key in the bar does what the key does, a click on a panel opens its view, a click on a process row selects it (twice opens the detail), a click on the CPU or RAM header sorts, the wheel scrolls and a right click goes back. SGR mouse reports only (on while the TUI runs, off when it exits); `ROG_MONITOR_NO_MOUSE=1` turns it off.
- TUI: the terminal window or tab says **Rog-Monitor** instead of `python` while it runs (window title through the xterm title stack, restored on exit; the Linux process name; the Windows console title).
- TUI settings (`c`): the History, System and Processes panels can be hidden one by one; the space goes to the panels left, and the choice is kept in `config.json` (`tui_panels_hidden`).
- TUI disk space view (`w`): the same read-only scanner as the app's disk view, from your home folder, in a background thread so the screen keeps refreshing. Each row has a bar split into your space and the system's, its share and size; Enter or `o` opens a folder, ← or `b` goes up, `y` switches to the file-type view, `r` scans again, `Esc` closes and quitting cancels a scan. Letter keys do everything the arrows do, so it also works in the Windows console. Nothing is deleted or moved from the TUI.
- Portable TUI: `scripts/build-portable.py` builds `dist/rog-monitor.pyz`, one file with `rich`, `markdown-it-py`, `mdurl` and `Pygments` inside (wheels from `requirements-lock.txt`, their licenses kept). It runs with `python3 rog-monitor.pyz` on Linux, Windows and macOS with nothing else installed, never offers to update itself, and reads the device profiles and `VERSION` from inside the file. CI builds it on Linux and Windows, checks `--once` and `--json` in a Python with no packages, and keeps it as the `rog-monitor-portable` artifact.
- Music mode on **external keyboards and mice** through OpenRGB (on by default, checkbox under the music options): every external device that OpenRGB already controls (the ones the RGB panel marks as controlled, never the laptop keyboard) follows the music engine's frames, zones spread left to right, up to ~33 updates a second. Only OpenRGB's SDK server on `127.0.0.1:6742` is used, no HID packet is sent; each device's colours and mode are saved first and put back when the music stops. The music options say which devices follow, or that OpenRGB is not running or controls none. `rog_monitor.openrgb_music` does the work for Electron and Tauri.
- TUI: when it runs from a git clone that is behind GitHub, it asks once on start whether to update now (`a`), skip this version (`o`) or ask later (`Esc`), with up to three lines of what is new. Updating is the same `git pull --ff-only` plus Python dependencies as the app's Update button, in the background; a pull that would touch local changes fails and leaves them. It then says to open `monitor` again, and to run the system installer again if `VERSION` changed. A skipped version is kept in `~/.config/rog-monitor/update-skip.json`; `ROG_MONITOR_NO_UPDATE_CHECK=1` turns the check off.
- Disk space view: every block says whether its space is yours or the system's (system and other users' space is hatched, with a legend and the two totals), a bar under the map shows the path, size, share and owner of the block under the pointer, and a **File types** view groups the scanned space by type (video, images, audio, documents, archives, disk images, code and data, programs) with the extensions inside. A file or folder of yours can be **moved to the trash** after a confirmation that names it, shows its path and size and has Cancel focused; `rog_monitor.disk_trash` checks again that it is inside the scanned folder, belongs to you, is not a system folder, the home folder, a mount point or already in a trash, and that no symlink sits above it, then renames it into the freedesktop trash (`~/.local/share/Trash` or `<drive>/.Trash-<uid>`) or `~/.Trash` on macOS. There is no permanent delete: a drive with no trash means the item stays. The map updates without scanning again. Electron and Tauri.

### Fixed
- Servers: adding, removing or changing a server no longer writes over a server list file that has an error, which could lose the servers in it. The file stays as it is and the message says so.
- Sidebar: only connected networks are listed, and "No connection" when there are none.
- GPUs: a laptop with an integrated and a dedicated GPU shows both, each with its own readings.
- Power profile: a switch is set again when the system undoes it, and the button shows the profile the laptop really runs. If the switch does not hold, one message says which profile is active.
- Fans page: Apply starts from the saved curve, changes only the edited fan and writes nothing when the saved curve is unknown, was changed elsewhere or was not edited. It also works in the Saver profile.
- Fleet: `monitor --fleet` no longer stops with "ZIP does not support timestamps before 1980" when the local time zone is west of Greenwich (1980-01-01 00:00 UTC is still 1979 there) or a file has a 1970 time, as on ostree systems. The collector is now written with a fixed date, mode and order for every entry, so it builds anywhere and the bytes are the same in every time zone.
- `--json-stream` could sleep a hair longer than `--interval` (`(t + 4) - t` rounds above 4 when the clock reads the same twice, as Windows' coarse clock often does); the wait is now clamped to one interval. This made a CI test fail now and then on Windows.
- Disk space view: folders have colours too. Each folder of the level on screen gets its own hue (12 in turn) and the folders inside it deeper shades of the same hue, with a coloured line on its header; files keep the colour of their type, in three shades by extension, so a folder full of one type is not one flat block. The colours no longer hide the hatching of system space.
- Disk space view: secondary and removable disks can be scanned. udisks mounts them under `/run/media/<user>/`, and the whole of `/run` was refused as a virtual filesystem; `/run/media` is now treated as the real disk it is (scanner, Electron and Tauri checks, and the trash rules, which still protect `/run/media` and `/run/media/<user>` themselves). Scanning a mount folder (`/run/media/<user>`, `/media`, `/mnt`) enters the disks mounted right under it.
- Disk space view: the window fills the app window instead of a small panel, every mounted disk from the Disks panel is one click away (no folder dialog), the largest files, extensions and types each get a bar, and files are coloured by type in the map (video, images, audio, documents, archives, disk images, code, programs, other) with a legend; the file-type view uses the same colours. The Tauri app scans natively in Rust with several folders read at once (same result as the Python scanner, about twice as fast on a cold disk in tests); a folder keeps up to 20 000 detailed entries (was 8 000).
- Music mode now keeps time with the song. With a band chosen (Automatic, Kick drum, Snare, Bass and the rest), the brightness pulse no longer waits behind a colour write, which takes about a second and held the keyboard to about one change per second whatever the beat; brightness and colour now have their own lanes (never two writes of the same kind at once). With one zone and no rainbow only the brightness pulses (the colour stays, so no slow writes), and audio blocks are half as long (~46 ms) so a beat reaches the keyboard sooner. The snare and whole-mix detectors also find their hits in quieter songs: the onset floor follows each band's recent level instead of a fixed value. Electron and Tauri behave the same.
- Desktop app: messages that come from the app itself rather than the window (config import and export dialog titles and errors, charge limit, power values, guardian settings, missing installer, system integration, audio capture tool, smartctl and asusd status) were Spanish-only; they now follow the language in `config.json` (or the system locale) in all 8 languages. One table, `desktop/main-messages.json`, is used by Electron and compiled into the Tauri shell, so both say the same thing. Fan messages are unchanged.
- Desktop app: the CPU watts cell is highlighted at your own CPU power alert threshold (Alerts / Thresholds), not at a fixed 140 W that only fitted one laptop. The GPU mode tooltips, the GPU mode toasts ("restart to apply", "log out to apply"), the settings error toasts, the Aura and OpenRGB install hints and the fan cap placeholder were Spanish-only; they now follow the chosen language in all 8.
- Update button (Electron, Tauri) and the TUI update offer: they compared the copy with the branch it tracks, so a clone left on an old branch (for example `feat/v22`) said "already up to date" while GitHub's main branch had new work. They now always compare with GitHub's main branch (`origin/HEAD`, `master`), and the update moves the copy to it when nothing would be lost: no local changes to tracked files and every local commit already there. Otherwise it stops and says why.
- Disk space scanner on Windows: subfolders were skipped as "another filesystem" (`DirEntry.stat()` has no `st_dev` there); they are now `lstat`-ed, and junctions and mounted folders are not entered. `os.nice` is only called where it exists.
- Update button: when the pull changes `desktop/package-lock.json` (a new Electron, for example), the app now runs `npm --prefix desktop ci` too, then says to close and reopen it; before, the new Electron was only installed by hand. If npm is missing or fails, the message gives the command to run. Same in the Electron and Tauri shells; the messages are in the 8 languages.
- TUI on other Linux machines: NVMe temperatures with native multipath (Fedora numbering), SATA temperatures with `drivetemp`, per-disk temperature in the system panel, CPU temperature fallbacks (`x86_pkg_temp`, `cpu_thermal`, `soc_thermal`), AMD GPU fixes (utilization, VRAM, name and watts were read from the wrong sysfs path; iGPU plus dGPU now shows the dGPU), more filesystems (`bcachefs`, `jfs`, `reiserfs`, `fuseblk`). The profile row says "Perfil ASUS" only on ASUS boards.
- TUI: a read error on the keyboard no longer stops the app (TUI-11); `--lang` accepts all 8 TUI languages.
- TUI: `p` no longer freezes the screen while power-profiles-daemon answers (the change runs in a worker, like `g`), and its error now names the profile instead of the GPU mode.

### Changed
- Roadmap: per-game / per-app profiles are dropped from P1 (in the app's roadmap and `docs/roadmap.md`). The P1 list is now the overlay, serious benchmarks and the single privileged helper.
- Roadmap (Help > Roadmap and `docs/roadmap.md`): Guardian 2.0 is off the P1 list (not planned; the guardian that exists stays as it is), P2 is marked as mostly done with what is left still listed in each item, and P3 is marked as next.
- App: the dashboard is back to its two columns (CPU, GPU, Fans and Lighting on the left; a wide History, Benchmarks, System, Battery, Disks and Events/Processes on the right), with the long panels as before. The packed grid of equal tracks is removed. The New UI theme is removed too: Magma is the default again, the other 12 palettes are unchanged, and a saved New UI choice opens in Magma.
- App: visual pass over every view and dialog (dark and light, 1600×1000 and 1280×800). Canvas charts can be drawn flat (one solid tint, no glow, square markers) through a `--chart-style` switch read by `ui-utils.js`, for themes that ask for it; leading emoji of translated labels (alerts, events help, light/dark/system) are hidden; selects, the game-session buttons, the wizard corner, the skeleton shimmer, the roadmap rail, core tiles and menu/dialog halos lose their radius, gradient or glow; roadmap bullets are square. All themes: drag/hide controls of empty cards are no longer half-visible, the Tutorial entry in the Help menu looks like its siblings, the top bar stays on one row at 1280 px, the sort arrow in the Processes header no longer wraps, dialog buttons line up (alerts, maintenance, dashboard settings), "My system" opens at the top, the text size buttons show the active size, and "Show {n} more" in events and the keyboard-test counter show their numbers. Benchmark cards and the benchmark detail, GPU and report toasts and the Aura profile tooltips are translated in the 8 languages, and CPU watts show `--` instead of `root` without RAPL access.
- TUI: polish without changing its look. The GPU name sits in the bottom border of the GPU panel like the CPU name; History shows four graphs over time (CPU °C, CPU %, GPU °C, GPU %; the watt and RAM graphs are gone); the top strip shows the battery (charging, discharging, full or not charging, with %) next to the profile; the System panel uses one grid, so the RAM bar has the width and columns of the disk bars; every disk gets one row with its bar, read/write rate, temperature and SMART summary (block stats and NVMe temperatures are now matched by device, so the second NVMe shows them too).
- **Version 24.0.0.** The work after 22.0.0 was never published as 23; it ships as 24.0.0.
  The Electron 45 shell stays available as the fallback. `VERSION` changes, so the app asks you to run
  `sudo bash scripts/install-system.sh` again (that also installs the polkit policy under Security).
- Desktop: the Tauri shell is now the default when it is built. `desktop/start.sh` runs `desktop/src-tauri/target/release/rog-monitor` if it exists and falls back to Electron otherwise; `ROG_SHELL=electron` forces Electron and `ROG_SHELL=tauri` fails with a build hint when it is missing. A build older than the checkout (after an update) is skipped in favour of Electron, with a rebuild hint. `scripts/install-desktop.sh` builds it when `cargo` and the WebKitGTK 4.1 headers are present (`--electron` skips it) and never fails the install over it. Measured under Xvfb without a GPU: 249 MB vs 427 MB PSS for the whole process tree.
- App: the event list and the all-processes modal show 10 rows and a "Show 10 more" button; changing the filter or the sort, or reopening, goes back to 10, and the refresh every few seconds keeps what you already opened. Events use the 60 the backend keeps (30 before). Sorting by CPU, RAM, PID or name stays in the column headers.
- App: the dashboard Processes card shows 10 rows with a "Show 10 more" button (all themes), like the event list and "All processes"; sorting by a column goes back to the first 10 of that order. It no longer fills its card with up to 25 rows.
- App: the dashboard Processes card always takes one page (10 rows, empty ruled rows when fewer processes are active, and the place of "Show 10 more"), so its height and the dashboard arrangement no longer depend on how many processes are running; a long process name is cut with an ellipsis instead of wrapping. The layout search now also counts the blank inside cards (a centered empty state) and refines its best arrangement by moving or swapping cards; in the e2e smoke the longest empty run is at most 99 px at 1600×1000 and 1280×800 (139 px at the large sizes), with few or many busy processes.
- AMD: RAPL also accepts `amd-rapl:N` powercap zones (AMD Zen normally appears as `intel-rapl:N`, which already worked; `energy_uj` stays root-only since kernel 5.10).
- Accessibility: every modal is a labelled `role="dialog"`; focus moves into an opened modal, Tab stays inside it and focus returns to the opener on close; unlabeled inputs and the nav-collapse button got translated names; active profile/GPU/theme/language/Aura-mode buttons expose `aria-pressed` and the top-bar menus `aria-expanded`.
- `scripts/bump-version.mjs` also bumps the plasmoid version and checks the Flatpak metainfo release.
- TUI: the CPU and GPU names in the panel borders use the theme's accent colour ("N/A" stays dim).

### Added
- Lighting: external RGB keyboards and mice are detected generically instead of from a fixed list of two ids. The backend reads sysfs only (bus, vendor and product ids, the device name and each interface's HID report descriptor) and groups interfaces per device; the vendor id gives the chip family (Sonix, EVision, Holtek, Razer, Logitech, Corsair, SteelSeries and others), and a standard HID LampArray is recognised. When OpenRGB's SDK server is running, its controller list (read only: count and descriptions) marks which devices it controls. Sinowealth devices are shown with a warning and never written to. The laptop's own ASUS keyboard stays with asusctl. The panel also notes that a keyboard's built-in effects and music mode are chosen on the keyboard with Fn.
- Music mode: the light follows the beat. A new **Follow** choice under the music options: **Automatic** (default) finds the most rhythmic part of the song among kick, snare, bass and the whole mix, locks on its tempo and pulses the keyboard on every beat, keeping time through short gaps and falling back to the bass when the song has no clear beat; or a fixed **Kick drum**, **Snare**, **Bass**, **Vocals** or **Whole song**; **Volume (classic)** is the previous behaviour, unchanged. The panel shows what it follows and the tempo ("Following: Kick drum · 124 BPM"). Same write cadence as before (one batch in flight, 90 ms apart), so the keyboard gets no more commands per second. Electron and Tauri share the maths (`aura-beat-model.js`, ported line by line to `music_beat.rs` with parity tests); about 0.2 s of CPU per minute of audio.
- TUI: new settings mode on `c`: power profile, GPU mode, per-fan cap and Gaming cap of a chosen fan profile, battery charge limit, theme, language and refresh interval. It uses the same commands and root helpers as the desktop app, writes `fan-curves.json` byte for byte like the app (tested against `desktop/main.js` under node) and never writes curves; every system change is confirmed first and shows the exact command. What a machine cannot do is listed disabled with the reason (Windows and macOS are read-only).
- **TUI on macOS (read-only)**: `src/rog_monitor/macsys.py` reads macOS itself with `ctypes`
  on `libSystem` (no new Python packages): CPU usage total and per core
  (`host_processor_info`), RAM as Activity Monitor counts it (`host_statistics64` +
  `hw.memsize`), swap (`vm.swapusage`), load, uptime (`kern.boottime`), local volumes
  (`getfsstat`; `/` counts the whole APFS container, like "Macintosh HD" in Finder), network
  with 64-bit counters (`NET_RT_IFLIST2`, Ethernet/Wi-Fi only), processes (your own measured
  per tick with `libproc`, other users' from `ps`), battery (charge, watts, cycles, health
  from `AppleSmartBattery`) and GPU usage (`IOAccelerator`, Apple Silicon, AMD or Intel).
  CPU frequency only on Intel Macs. **Not exposed**: CPU/GPU temperatures, fan RPM and CPU
  watts (they need root through `powermetrics` or the private SMC); the TUI says "not
  exposed by macOS without root" and never asks for `sudo`. `p` and `g` show a notice;
  `--desktop` explains that the desktop app is Linux-only. Config and history stay in
  `~/.config/rog-monitor` and `~/.local/share/rog-monitor` (or `$XDG_CONFIG_HOME` /
  `$XDG_DATA_HOME`), the same paths the Tauri shell uses.
- Overlay: new **1% low** reading in the FPS row (off by default; tick it in the overlay settings, the live preview shows it). The backend computes it from the `frametime` column of the same MangoHud log as the FPS: 1000 / the mean of the slowest 1 % of the recent rows (last 10 s, extended to at least 100 rows but never past 60 s; cached 2 s). With fewer than 100 rows, or a log without `frametime`, it shows `—`. MangoHud logs one row per `log_interval` (500 ms with the logging the app sets up), not every frame, so it approximates the per-frame 1% low. New additive snapshot key `fps_low1` (`null` on Windows). MangoHud's own game mode does not show it.
- TUI on Windows (read-only): native WinAPI readers through `ctypes` for CPU (total, per core, clocks), RAM and page file, disks, network, battery, processes and uptime; NVIDIA through `nvml.dll`; temperatures, CPU watts and fan RPM from LibreHardwareMonitor's local web server when it runs. Keyboard through `msvcrt`, resize by polling, config under `%APPDATA%`/`%LOCALAPPDATA%`. `p` and `g` show a notice instead of acting.
- Tauri 2 desktop shell (default when built, see Changed) in `desktop/src-tauri/`: same renderer, same
  backend and the same 67 IPC channels as the Electron shell; ~240 MB vs ~437 MB PSS in
  the same Xvfb test.
- Persistent history: the backend keeps one row per minute (average and maximum of CPU/GPU temperature, CPU/GPU usage, RAM %, CPU/GPU power and the fastest fan's rpm) in a local SQLite file (`~/.local/share/rog-monitor/history.sqlite`, 30 days by default, pruned hourly). Only one process writes when the TUI and the app run together. The app adds a **Long-term** button in History (24 h / 7 d / 30 d charts, CSV export, on/off switch and retention); the TUI shows the last 24 h with `l`. Turn it off with `history.enabled` in `config.json` or from that modal.
- **My system** (System provenance / anti-scam report): new view in the app (System → My system) and the TUI (`s`). It lists the DMI manufacturer, model and BIOS, an OS-install estimate (earliest of the root filesystem birth time, `/etc/machine-id`, `/var/log/installer` and the first line of the pacman/dnf/apt log), uptime, the journal boot count when the journal is readable without root, disk power-on hours and power cycles from the SMART cache, and battery cycles, wear and manufacture date. Every value shows its source and a confidence label (hardware-reported, kernel/OS estimate, not exposed). CPU and GPU lifetime hours are shown as not exposed: Linux has no such counter. Serial numbers need root and are not read. Backend: `rog_monitor/provenance.py` (cached 60 s / 10 min / 1 h), snapshot key `provenance`.
- **Disk depth**: the disks panel and the TUI show the temperature of every disk (NVMe via hwmon, SATA via `drivetemp`, otherwise the SMART-cache value with its age), last and next periodic TRIM from `systemctl show fstrim.timer` (no root, cached 10 min, "no systemd" handled) plus continuous TRIM from the `discard` mount option, and the last SMART self-test result and the power-on hour it ran at. The SMART cache now also stores power cycles and the self-test log; old cache files keep working. Starting a self-test needs root and is not in the app yet (it needs a new `rog-ctl.sh` action); the panel shows the `sudo smartctl -t short` command instead.
- Disks: new read-only **disk space view** (WizTree-like) from the Disks panel (SPACE USAGE). You press a button and pick a folder (home by default); `python -m rog_monitor.disk_usage` scans it in a separate, niced process (iterative `os.scandir`, allocated sizes from `lstat`, no symlinks followed, one filesystem only, /proc /sys /dev /run skipped, permission errors counted, time/entry budget, cancel keeps a partial result). The modal shows a neutral squarified treemap with drill-down and breadcrumb, the largest files of the current folder and per-extension totals, 10 rows at a time. It never deletes files. New IPC: `disk-usage-pick-folder`, `disk-usage-start`, `disk-usage-cancel`, events `disk-usage-progress` / `disk-usage-done`.
- Drivers (read-only): new inventory of the kernel, GPU (NVIDIA kernel module vs user-space library, amdgpu/i915/xe with the Mesa package version), Wi-Fi/Bluetooth/Ethernet (Wi-Fi firmware via `ethtool -i` when installed), every PCI device with its bound driver and ASUS pieces (asus-nb-wmi, asus_wmi, asusd version from the package). It detects the distro family (Arch/Omarchy, Fedora, Fedora Atomic, Debian/Ubuntu, openSUSE) and shows the update command to copy; the app never runs it. "Outdated" is flagged only where an offline check is honest: NVIDIA module/library mismatch (reboot pending) and the running kernel's modules removed by an upgrade. The dGPU is never woken (the version comes from the libnvidia-ml file name). App: SYSTEM > DRIVERS modal with copy buttons (new IPC channel `get-drivers`); TUI: `d` view. Backend: `python -m rog_monitor.drivers --json`, cached 300 s.
- Platform profile on any vendor (read-only): the snapshot has a new additive `platform_profile` key (current profile, `platform_profile_choices`, kernel provider, whether asus-wmi is present). Without the ASUS interface the app and the TUI label it "Platform profile" and list the choices; changing it needs root and the privileged helper, which does not exist yet.
- Customizable overlay: 3 looks (Classic, the usual panel and the default; Plain, text only with a black outline; Compact row, everything on one line), row order with move up/down buttons (keyboard accessible), a live preview inside the editor (the same card as the overlay, with live or sample data), an X/Y offset bounded to what fits on the chosen monitor with a "Back to the anchor" button, and new metrics: disk read/write (MB/s) and battery % / W (yellow at ≤ 20 % and red at ≤ 10 %, only while discharging). Saved preferences migrate on their own (v3): without changing anything, the overlay looks the same as before. No new timers or per-sample IPC; MangoHud game mode is unchanged and warns that disk and battery are not shown there. `scripts/contrast-check.mjs` also checks the contrast of each look.
- Benchmarks: every run now has a **verdict** — STABLE, THROTTLING or HEADROOM — with the one or two reasons that decided it, with numbers (p95 temperature vs TjMax / alert limit, throughput drop between the first and last third, package throttle time, CPU clock vs max, fan-cap verdict). Pure `compute_verdict` with table-driven tests; named thresholds in `docs/BENCHMARKS.md`. Shown in the benchmark detail view (neutral; amber/red only for THROTTLING) and in the new terminal report (`python -m rog_monitor.benchmarks cpu --text`), 8 languages.
- Benchmarks: CPU **sub-tests by operation type** (integer, floating point, "bulk" native-stdlib `zlib.crc32`) per P-core / E-core group on Intel hybrid CPUs (one group otherwise), one worker pinned per logical CPU with `os.sched_setaffinity` (falls back to unpinned and says so). Run after the CPU test in the app (`--split-seconds 3`, about 12 s on 4 CPUs, about 25 s on a hybrid laptop) or alone with `split`. **AVX is not measured**: it needs native code, and the app, the terminal report and the docs say so instead of faking it. `SIGTERM` now stops the load workers cleanly.
- Lighting: music mode by zones and a rainbow option (roadmap "Full RGB", partial). With "By zones" on, the spectrum is split into log-spaced FFT bands, one per keyboard zone (bass on the left, treble on the right), with per-band auto gain, smoothing and peak hold; "Rainbow" spreads hues across the zones and drifts them slowly, with a nudge on each beat; "Sensitivity" goes from 50 to 200 %. A small square-cell preview shows the zones. Zones are used only when asusd reports Key1..Key4 (`SupportedBasicZones`, read-only D-Bus) and `asusctl aura effect static` accepts `--zone`; otherwise music mode stays single-zone (as before) and the panel says zones are not supported on this keyboard. Writes keep the old cadence (one write in flight, at least 90 ms apart, one zone per write) through the same non-root asusd/asusctl path; if the keyboard rejects `--zone`, music mode drops to one zone for the session. Music frames no longer overwrite the saved "last applied" Aura state. Tested only with fake writers and fake asusctl/busctl output, not yet on a real 4-zone keyboard.
- Tauri shell: music mode by zones, rainbow and sensitivity ported to Rust (`music_zones.rs` mirrors `aura-zones-model.js`, with unit tests cross-checked against values from the JS model); same cadence and the same one-zone fallback when the keyboard rejects `--zone`. Without options it behaves as before.
- Flatpak (experimental, monitoring only): manifest `packaging/flatpak/io.github.marshallgomez1103.RogMonitor.json` (freedesktop 25.08 + Electron base app, pinned `rich` wheels and Electron zip), `.desktop` and AppStream metainfo, and `docs/FLATPAK.md` with build steps, permissions and what works inside the sandbox. Default permissions exclude `org.freedesktop.Flatpak`, host/home, network and `--device=all`; privileged actions through `flatpak-spawn --host` are documented as an opt-in that is not wired yet. Not built with `flatpak-builder` nor tested on hardware. CI validates the manifest JSON, the `.desktop` file and the metainfo.
- Plasma 6 widget (`packaging/plasma/`): CPU/GPU temperature and usage plus the active profile, square in the panel, amber/red only at the alert thresholds (with a text cue). It reads the new `--json-summary` CLI mode every 5 s (configurable). Not tested in a real Plasma session yet.
- CLI: `--json-summary` prints a small one-shot JSON (CPU/GPU temperature, usage, `na`/`ok`/`hot`/`crit` level, profile) for panel widgets.

### Performance
- Backend: one `/proc` scan per tick (top-memory reuses the CPU scan) and the schema-2 encoder reuses its validation JSON instead of two deep copies: 6.3 ms to 4.1 ms of CPU per tick with 93 processes.
- macOS: per-tick reads are `ctypes` calls (no process per tick); `ioreg` (battery every
  10 s, GPU every 2 s) and `ps` (every 3 s) run in a background thread with a cache, so a
  slow call never delays the screen.

### Tests & CI
- CI: `tests.test_cli_modes` passes on Windows: the `--procs-all` tests fake the reader of the branch they pin (procs on Linux, winsys on Windows, both on every OS), the `--desktop` launch tests pin the Linux branch, a new test covers `--desktop` on Windows (message, exit code 2, nothing launched), and the fake-`/proc` end-to-end test runs on Linux only.
- CI: new Windows job (real WinAPI tests, `--once`, `--json`, `--procs-all`) and Fedora/Arch container jobs; workflow token is read-only.
- CI: new `tauri-shell` job (rustfmt, clippy with warnings as errors, Rust tests, release
  build, launch under Xvfb with a RAM check).
- CI: new `tui-macos` job on `macos-latest`: simulated readers (`tests/test_macsys.py`,
  mocked `sysctl`/`ioreg`/`ps`/route-message buffers and a full simulated-macOS TUI at three
  sizes) plus the real `libSystem`/IOKit calls (`tests/test_macsys_live.py`), then
  `--once | grep "ROG MONITOR"`, `--json` and `--procs-all`. The Fedora/Arch jobs also run
  the simulation.
- CI: new `tauri-macos` job: `cargo clippy -D warnings` and `cargo build --release` of the Tauri
  shell on `macos-latest` (no Rust code changes were needed; `cargo test` stays Linux-only
  because some tests read `/proc`). The coverage floors stay at 80 % (Python) and 90 %
  of lines (Node).

### Docs
- `README.md`: new "macOS (terminal UI)" section (what works, what is not exposed, how to run
  it). `docs/supported-devices.md`: macOS row and the macOS runners under "CI only".
  `docs/roadmap.md`: macOS item and what 24.0.0 adds.

### Known limits / pending validation
- **macOS** is covered only by mocks and the `tui-macos` CI job on GitHub's `macos-latest`
  runners (a VM without battery, possibly without a GPU entry), not by a real Mac. Temperatures, fans and CPU/GPU
  watts are not shown there. A macOS desktop app is future work: the Tauri shell compiles
  in CI but has not been run or packaged on macOS.
- **Windows** TUI: CI runners only, no real laptop.
- **Wayland**: overlay positioning (corner, always on top) is still unverified.
- **Installer**: `install-system.sh` is dry-run in CI; a clean-VM run for 24.0.0 is pending.
- **Thermal**: no run under real heat has been recorded for 24.0.0.
- Music mode by zones: fake keyboards only (no real 4-zone keyboard yet); Flatpak not built
  with `flatpak-builder`; the Plasma widget not tried in a real Plasma session.

## 22.0.0 — 2026-10-14

- TUI: hero strip with CPU/GPU temperature and usage, VRAM and profile; History graphs on fixed scales (30-100 °C, 0-100 %, watts) with one-line titles and a real time axis; events replaced by a one-line alert badge (`v` still opens the full list); layout adapts to width (1/2/3 columns) and height.
- Fans (`rog-profile-sync.sh`): the service follows the curve and the rpm cap (6000 rpm in Performance by default) and no longer pins the fans: the slow-fan interlock raises each fan to its cap, not to full speed, and releases after 30 s without a slow fan. Two narrow steps cover real emergencies only: 6500 rpm when the CPU or dGPU median stays at 97 °C or more for 6 s (released below 96 °C, at least 20 s), and full speed (pwm 255, about 7000 rpm) at 99 °C or more for 6 s (released below 98 °C, at least 20 s). At idle (CPU and dGPU utilization under 20 %) the fans stay near 4100 rpm unless the sensor is hot. Reinstall the service to apply it.
- Overlay: botón OVERLAY en la barra (Ctrl+Shift+O, bandeja); modo compatibilidad XWayland que respeta monitor y esquina (requiere reiniciar); modo juego MangoHud; rediseño. Parcial hasta probarlo con juegos reales.
- Overlay v2: estilo MangoHud de alto contraste (fondo negro 85 %, números blancos en negrita, color por fila, contraste ≥ 4.5:1 comprobado), tamaños S/M/L/XL en vivo (M por defecto), disposición vertical y cada métrica activable por separado (uso %, temperatura, W y frecuencia de CPU/GPU, RAM, VRAM, FPS, ventiladores). El modo juego MangoHud usa las mismas métricas y tamaño.

After the post-90 audit (`docs/audits/2026-10-11_post90/`). **Root-side scripts changed** in this
release (`rog-profile-sync.sh`, `rog-ctl.sh` paths and the fan watchdog) and `VERSION` is
now **22.0.0**, so the app detects the old installed copies and asks you to reinstall them:
run `sudo bash scripts/install-system.sh` once after updating (`--dry-run` first). Short
SHAs below point at a representative commit; the full list is the range `7d49333..HEAD`.

### Security
- The Python path to `pkexec` now verifies `VERSION` and root ownership of the helper,
  like `desktop/priv.js` already did (`c0ca804`). Running as root from the installed
  copy no longer compares `VERSION` against the user's checkout, which had made
  per-profile power limits fail with "needs install" (`14da3e4`).
- Recovery: uninstall and `docs/RECOVERY.md` use the root-owned safe-mode script, and
  power is restored through the calibrated profile (`335aa55`). ADR-0006 (host safety)
  documents the rules for testing on a real machine.
- The known `npm audit` finding in `electron-builder` (no patch available, only affects
  packaging) is recorded instead of ignored (`067bda7`).

### Fixed
- **Dragging chart rows in the editor did nothing with a real mouse** (the native HTML5
  drag was only tested with synthetic events). Reordering now uses Pointer Events
  (4 px threshold, drop indicator, Escape cancels) and is tested with real CDP mouse events.
- **Fans stuck high after the machine cooled down** (the firmware kept the old speed until
  the curve was rewritten). The `rog-profile-sync` watchdog now covers all three profiles:
  it looks at fans spinning at **3000 rpm or more** and compares each with what its own
  curve asks for at the **hottest** of CPU package and dGPU temperature (dGPU read without
  waking it), using the calibrated PWM-to-RPM table. A fan is "stuck" when it is above that
  by more than `max(900 rpm, 25 %)` for **60 s**; then all curves of the active profile are
  re-applied, with a **180 s** cooldown and a journal line saying whether the fans came back
  (`34f710d`, `15cf096`, `2b6d9d6`). An earlier iteration of the watchdog only looked at
  fans at >=4500 rpm, so quiet and balanced never triggered. The firmware behavior was observed on one ROG laptop; the
  watchdog logic is unit-tested with a fake sysfs but **not yet validated on real hardware**.
- Curve comparison covers all 8 points (a change in the low part of a curve was not
  applied until the next profile switch), and enabling a curve retries once on `EINVAL`
  (race with `asusd`) (`2b6d9d6`).
- The quiet profile never received its PL1/PL2: Dynamic Boost is now clamped to the live
  firmware range (quiet allows 0..0) instead of refusing the whole set (`2b6d9d6`).
- **Per-profile power limits almost never applied**: the firmware answers EBUSY right after
  a profile switch; the service now retries every <=30 s (5 tries) (`2fede12`).
- Values with no source no longer pretend to be `0`: `cpu.hot90`, `cpu.throttle_count`,
  `battery.on_ac`, RAM and swap, `uptime` and the network rate are `null` when `/proc` or
  sysfs cannot be read, and the TUI shows `N/A` (`4fe4693`, `884b3de`, `a1cecf9`,
  `3747691`). `procs_vram` carries a stable `reason_code` (`c90c80c`). Schema stays 1.
- Battery `charge_*` (uAh) was reported as Wh (`37356f0`). A reused PID could give negative
  CPU in the full process list (`405d1f3`). Network rate could go negative after a counter
  reset; TUI spun at ~94 % CPU with no terminal; a paused backend could be left stopped
  (state T) on restart (`5b0052f`, `58cee5e`).
- Robustness against malformed files and readers that fail: a bad `config.json`,
  `device.json`, `power-baseline.json`, `aura.json`, MangoHud CSV, game-session JSON or
  settings payload (NaN, Infinity, wrong types) no longer produces a traceback or breaks
  snapshots (`dae1295`, `4a54ad5`, `b94771e`, `ed2d6d8`, `41e9691`, `c8bc6af`, `1f9f53d`).
  A NaN/inf reading no longer contaminates benchmark maxima and the result JSON
  (`3eb4868`). Each reader in a sampling tick is isolated: one failing reader no longer
  discards the whole tick, and `BrokenPipeError` ends `--json-stream` cleanly
  (`8762d8c`, `a4562ee`, `fc80a33`, `b5343a3`).
- Desktop: benchmark cards were clipped and the list did not scroll (`a76b699`); EXPAND was
  too faint (`a50bc5b`); E-core usage bars were invisible in the CPU cores view; EPP text
  overlapped Uptime (`17cb34d`).
- CI: the Electron binary is downloaded explicitly and the job uses Node 22, so the E2E
  smoke runs green on GitHub (`c878859`).

### Changed
- **One version source**: the `VERSION` file. `node scripts/bump-version.mjs X.Y.Z`
  rewrites `desktop/package.json` and `package-lock.json` (both fields) and prints the manual
  checklist; `--check` and the test suites fail if any copy diverges. The Python core and
  the desktop app read only `VERSION` (the `ROG_MONITOR_VERSION` override is gone).
- **The version is shown only in Help -> About** ("ROG Monitor 22.0.0 - core 22.0.0" and the
  app folder); it no longer appears in the status bar or the roadmap pill.
- **Electron 44.7.0** (from 42.11.12) and GitHub Actions bumped to `checkout` 7,
  `setup-python` 7, `setup-node` 7 and `upload-artifact` 7 (Dependabot, `9d1a483`,
  `d1733b1`).
- Default fan curves start at **50 C** and are identical in the service and the app; the
  editor axis spans 40-105 C (`2b6d9d6`).
- Fan animation is smooth by default; Configuration -> "Fan animation in saver mode"
  switches it to stepped frames (`2dd4f66`).
- Process tables (`#procs`, `#ram-procs`, `#allprocs`) share one sort model and one style
  rule, and expose `aria-sort` (`49ef464`, `d322915`, `d7944ae`).
- Benchmark delete no longer destroys the result immediately (see **Added**), and EXPAND and
  delete are real buttons with their own `aria-label` (`5715ea9`).
- The history chart editor was rebuilt on a pure model (`chart-editor-model.js`); legacy
  chart keys are rejected instead of shown (`2d22a2c`, `e67f82e`).
- The sampling cadence follows the monotonic clock (1.00 s instead of ~1.13 s) (`a8f68cd`).

### Added
- **Chart editor** (History -> Charts): choose which charts show, reorder them with the
  arrow buttons, Up/Down or Alt+Up/Down, or drag by the handle; quick presets; Escape
  closes the editor and returns focus to its button (`2227049`, `521b6b4`, `9cae37e`).
- **`NO DATA · N s` notice** and dimmed panels when the backend stops sending samples
  (threshold 6 s, visible window only); every snapshot carries `ts` (`22aed9a`). The gaming
  overlay dims too, and shows FPS as N/A when it was requested (`8a30bc4`).
- **Six panel states** (`loading`, `ok`, `empty`, `unsupported`, `error`, `stale`) as a pure
  model in `desktop/renderer/widget-states.js`, replacing the old four (`3f04ff5`). The
  `unsupported` state is still drawn like `empty` until the CSS supports it.
- **Undo** (6 s toast) when deleting a benchmark result (`5715ea9`).
- CPU card shows **usage %**; processes show **cores used** (2.35) instead of "235 %" and
  fill the available space (up to 25 in the desktop app; the TUI keeps 5) (`563cf4c`,
  `2dd4f66`).
- History usage mode: CPU % and GPU % on 0-100, **RAM and swap in GiB on 0..total**.
- **RAM, swap and disk-full alerts** (the RAM/Disk event filters now have producers)
  (`95810a1`). IOPS and % busy in the disk panel (`00d00a5`).
- "GPU mode" explained and hidden when `supergfxd` does not report it (`d38c191`).
- `README.md`: Requirements, widget states, chart editor, fan watchdog, opt-in thermal
  guardian, quality gates and an honest note on which screenshots are old.
  `scripts/check-docs.mjs` fails if those facts drift.

### Tests & CI
- **Python coverage 52.28 % -> about 90 %**: CI floor raised **50 -> 80 %** (`22171b7`,
  measured 90.54 % on Python 3.12 in CI when the floor was raised). New suites exercise
  `cli`, `procs`, `fps`, `settings`, `gpu`/NVML, `power`, `power_control`, `fans`,
  `game_session`, `aura`, `benchmarks` and `app` orchestration with fake sysfs, clocks and
  runners (`751919e` ... `e491ee2`). The live-GPU shape test is now opt-in
  (`ROG_LIVE_GPU=1`) because it could wake the dGPU (`e89e1f6`).
- **Node coverage** floor 90 % of lines (CI: `node --test --experimental-test-coverage`);
  `desktop/test/*.test.js` also covers the pure models for processes, chart editor,
  widget states, the overlay stale state, benchmarks and this docs checker.
- `scripts/check-docs.mjs` (README/CHANGELOG facts, personal paths, relative links) runs
  with `node scripts/check-docs.mjs`; it is **not wired into CI yet**.
- Baseline before the v22 work: 162 Python tests, 46 Node tests, E2E 29/29; dependency
  versions pinned in `requirements-lock.txt` (`4c49a4d`).

### Performance
- Exact sampling cadence (1.00 s instead of ~1.13 s).
- Atomic writes for config, fan curves and autostart; timeouts on blocking calls (`6b89e8d`).
- The per-process VRAM list refreshes in the background: the tick no longer waits up to
  6.5 s for `nvidia-smi` (`e41b5c4`).
- Measured with the app visible on the maintainer's machine (Wayland, one machine, not a
  general benchmark): smooth fan animation ~58 % CPU, stepped "saver" animation ~18 %, no
  animation ~11 % (`2dd4f66`, `77885ea`). Smooth is the default.

### Docs
- Roadmap: v22.0.0 current, overlay and benchmarks marked **partial** with
  what is done and what is missing; Guardian 2.0 and the single privileged helper stay
  future work. The unproven promise of an overlay over KDE/Wayland was removed (`98f1883`).
- `docs/RECOVERY.md` uses the root-owned safe-mode and restores power through the
  calibrated profile. ADR-0006 (host safety). The v22 plan, status and checkpoint notes
  live in `docs/agent-work/v22/`.

### Known limits / pending validation
- **Wayland overlay not validated**: the gaming overlay has not been verified over
  fullscreen games on KDE Wayland.
- **Installer in a clean VM not validated**: `install-system.sh` was only exercised with
  `--dry-run` and on the maintainer's machine, not on a fresh VM.
- **Real thermal test of the fan watchdog pending**: the owner still has to run a heat and
  cool-down test on hardware after installing the new root scripts
  (`journalctl -u rog-profile-sync | grep -i fan`).
- Overlay (opt-in) and benchmarks are **partial**; the roadmap lists what is missing in each
  (for benchmarks: the extra GPU stress test, a per-core CPU split and a stable /
  throttling verdict). Guardian 2.0 and a single polkit helper are future work, not shipped.
- Screenshots `01`-`07` and the demo GIF in the README predate v22.

## 21.0.0 — 2026-10-10

Hardening release from a full audit (security, correctness, performance, tests).
**Breaking for system integration:** root helpers moved to root-owned locations —
run `sudo bash scripts/install-system.sh` once (`--dry-run` first). Until then the
app reports "system components missing" for privileged actions.

### Security
- **Privilege boundary:** root never executes or imports user-writable code. Helpers
  are installed root-owned in `/usr/local/libexec/rog-monitor`, the Python package in
  `/usr/local/lib/rog-monitor`, root Python runs isolated (`python3 -I`). The app only
  `pkexec`s those helpers (`desktop/priv.js` allowlist, owner/version checks); every
  `pkexec sh -c "<string>"` was replaced by `rog-ctl.sh` with validated argv.
- Input validation: power limits refused out of range / non-numeric; fan curves
  validated (8 points, increasing temps, PWM floor when hot) in the app and again as root.
- Root reads of user JSON refuse symlinks/FIFOs and cap size; guardian state writes
  no longer follow symlinks. Root units: `NoNewPrivileges`, `ProtectSystem=full`, `PrivateTmp`.
- `enable-asusd.sh` refuses user-owned binaries (Homebrew) unless explicitly overridden.
- User PATH dirs appended, never prepended, for spawned commands; HTML escaping of
  process/disk names in the renderer.
- Complete, idempotent uninstall (`--dry-run`, `--purge`) and `docs/RECOVERY.md`.

### Fixed
- **TUI:** mouse clicks, wheel and unbound keys no longer make the screen "jump"
  (escape sequences were leaking as keys and every key re-sampled the history).
  Mouse tracking is off; Esc closes overlays; small-terminal notice; N/A with reasons;
  the TUI no longer freezes after the first alert.
- **Desktop:** the backend now resumes after minimizing (it stayed frozen).
- **Thermal guardian 2.0:** never writes `throttle_thermal_policy` (it set *silent*
  when meaning performance); restores to the current profile's limits instead of a
  stale value; recovers after a crash mid-cut; hysteresis + gradual restore;
  **simulation mode** (on by default for the first enable) and one traceable
  `decision=… reason=…` log line per decision.
- CPU usage double-counted guest time; warm-up samples no longer report 0 %.
- Corrupt `fan-curves.json` is backed up instead of losing calibration; atomic config writes.
- NDJSON stream survives a failing sample; first line is primed.

### Changed
- GPU telemetry via NVML instead of spawning `nvidia-smi` every second (subprocess
  churn 1.5/s → 0.13/s) and the dGPU is **not woken** when runtime-suspended
  ("dGPU asleep" state in the UI). Slow probes cached with TTL/backoff.
- Snapshot carries `schema: 1`; series stay aligned (gaps are `null`, charts break lines).
- Events: context (`source/type/value/threshold`), combinable filters (desktop) and a
  severity filter key `f` (TUI), per-key cooldown, hysteresis and `×N` dedup.
- Benchmarks: recorded conditions, warm-up, repetitions, p50/p95/p99, CPU throughput,
  JSON+CSV export (`docs/BENCHMARKS.md`).
- Metrics: RAM available/cache, swap %, disk IOPS and busy %, NVMe temperature, LUKS/dm
  and removable disks resolved correctly.
- Design tokens, stale/loading/error states, visible keyboard focus, dialog roles,
  contrast fixes, reduced-motion; memory shown in GiB/MiB.
- Electron 42.11.12.
- SMART: no-root capability per disk, cached last reading (`~/.cache/rog-monitor/smart.json`,
  stale after 24 h) with age/origin in the app and a SMART line in the TUI; fresh
  readings stay a user-initiated pkexec action.
- History: CPU %, RAM % and swap % series; desktop history toggle "Temp/W ↔ CPU/RAM usage";
  extra TUI sparklines when the terminal is wide enough.
- Translations completed for fr/it/pt/zh/ja/ko (power, game session, cores: 720 strings).

### Tests & CI
- New stdlib suites: unit, contract (Python↔JS), PTY TUI, guardian simulation,
  installer dry-run; `node:test` suites; CI runs them all plus an Electron E2E smoke
  (`scripts/e2e-smoke.mjs`) under xvfb, `bash -n` on every script, Dependabot.
- `scripts/measure.py` measures the monitor's own CPU/RAM/subprocess cost.
- Docs: `docs/ARCHITECTURE.md`, ADRs 0001-0005, compatibility matrix.

## 19.0.0 — 2026-06-25

Launch-prep release: command transparency, the Diagnostics fix, and P0/Launch
readiness (AppImage, i18n CI, contributor docs).

### Added
- **Command transparency** (Help → System Commands): lists every privileged
  command the app can run with `pkexec`, showing the literal command exactly as
  executed plus *what it does* and *why it needs root*, in all 8 languages. The
  literal command is also shown in the Power confirm dialog and the SMART panel.
- **AppImage packaging** via `electron-builder` (`cd desktop && npm run dist`); the
  Python backend, scripts and VERSION are bundled as `extraResources`.
- **i18n validation in CI** (`scripts/validate-i18n.mjs`): fails on a missing base
  language (en/es), any undefined `data-i18n` in `index.html`, or a transparency
  command without its texts; warns on untranslated non-base languages.
- `docs/TRANSLATING.md` — how to add or fix a language.
- **Keyboard test is now click-to-activate**: keys are captured *only* while the test is
  on (no more background scrolling), and you exit with **Shift+Esc** (so Escape itself can
  be tested).
- **Selection animations**: a lightweight CSS sweep when picking a power profile
  (AHORRO/BALANCED/PERFORMANCE) or GPU mode, plus a subtle glow on the top-bar menus
  (respects `prefers-reduced-motion`).
- **Battery clarity**: hovering WATTS when it reads `0 W` on AC explains it (plugged in,
  battery at/above the charge limit = normal); CYCLES `N/A` keeps its "firmware doesn't
  report it" tooltip.
- Roadmap (P1): **customizable overlay** — themes, per-monitor placement, and a picker for
  which metrics to show (8 languages, in-app and docs).

### Fixed
- **Diagnostics hub opened nothing**: `diagnostics.js` and `roadmap.js` both declared
  a global `_t`, so the browser failed to parse `diagnostics.js` entirely. Renamed the
  diagnostics helper to `_dt`; the button is also wired on the proven path.
- **Dead space bottom-left** on the dashboard: instead of moving blocks between columns
  (reverted), the last block of each column now stretches to fill its height via CSS, so
  no gap remains. A one-time migration corrects layouts touched by the earlier attempt.

## 18.0.0 — 2026-06-24

Hardware diagnostics release. Disk and battery health, a diagnostics hub with
interactive hardware tests, explainable events, and i18n/UI bug fixes.

### Added
- Battery health panel: wear / health %, charge cycles, current vs design
  capacity, live charge and watts (backend fields also surfaced in the TUI).
- Disk panel: live usage, temperature, model, filesystem and read/write I/O
  rates, plus on-demand **SMART** (power-on hours, cycles, SSD wear, reallocated
  sectors) via a single `pkexec smartctl -j` call, cached per session.
  `smartmontools` added to the installer dependencies.
- Diagnostics hub (Tools → Diagnostics): CPU/GPU/iGPU/battery/fans/
  motherboard info cards plus interactive keyboard, speaker (L/R) and display
  (full-screen color) tests. Motherboard info read from DMI without root.
- Events are now clickable and categorized by type, with a per-type explanation
  modal translated into all 8 languages, and a type filter.

### Fixed
- Benchmark detail strings now go through i18n (were hardcoded Spanish).
- Benchmark and event exports are generated in the active language.
- Processes "per-core" (% CORE) column neon now renders like the other columns.

## 17.0.0 — 2026-06-23

Pre-launch polish pass. Stability, modal/auth UX, navigation, widget
interactions, high-zoom layout, and a fully translated roadmap.

### Fixed

- **The freeze is gone.** On window restore under KDE/Wayland the
  `restore`/`show`/`focus` events can arrive out of order, leaving the backend
  stuck in its power-saving `SIGSTOP` so charts froze and the cursor stuck. A
  watchdog now tracks the last stats line and force-`SIGCONT`s (then respawns)
  the backend if it goes silent for >5 s; the UI shows a "reconnecting…" pill
  instead of going mute. `procs.py`'s `/proc` scan is wrapped in
  `signal.alarm(1)` so a D-state process can't hang the stream.
- **Confirm dialogs render above the backdrop.** Chained modals (e.g. GPU
  clock-offset confirm over the Power Center) used to appear *behind* the dim
  layer; the active confirm now uses `.modal-top` (z-index 60, toast 90) and is
  focused.
- **High-zoom layout.** Removed the dark-pink void under LIGHTING (a Neon Nights
  radial bleeding through a flex-stretched block → `main { align-items: start }`)
  and capped the keyboard-detection box (`#peripherals` max-height + scroll) so
  it no longer grows without bound.
- **Core hover no longer reflows the grid.** "Click for details" is now a
  floating tooltip instead of an inline zoom that misaligned every core.

### Added

- **Themed pre-confirm before pkexec.** A single ROG-styled dialog lists the
  exact values about to be written (PL1/PL2, GPU TGP, clock offsets…) and notes
  a password will be asked. The password stays with `pkexec` — never handled
  in-app.
- **Redesigned toasts** with ok / warn / error variants (color + icon).
- **CONFIGURATION is a first-level button** (one click, no longer nested in
  Tools) and a 🌐 language globe is always visible; the duplicate in-Config
  language grid was removed (single source). The top nav bar collapses with a
  chevron (state persisted).
- **Power profiles** animate on switch and carry per-button tooltips
  (Saver / Balanced / Performance).
- **Grab a fan to pause its spin** animation; it resumes on release.
- **(i) info on VRAM modes** explaining C = compute, G = graphics, CG = both;
  the RAM process list is sortable by RAM / name / PID like the CPU one.
- **Roadmap fully translated.** The whole timeline — current capabilities and
  the complete v1→v17 history, not just the future phases — now renders in all
  8 languages and re-paints on language change.

### Removed

- The blinking "Live" indicator (over-animated; replaced with a calm lamp).

## 16.0.0 — 2026-06-20

### Fixed

- **i18n now covers the whole app, live.** Changing language translates everything
  visible without reopening modals — including the text shown in native system
  `window.confirm()` dialogs, toasts/status with interpolated values, Aura status,
  and the benchmark buttons/labels. The language-change hook now re-paints already
  visible dynamic content (Aura state, open benchmark modal, inline history, process
  table). 67 new keys across all 8 languages.
- **Process table: the highlighted column follows the sort.** The CPU column was
  always neon regardless of sort order; now only the actively-sorted column is
  highlighted (`data-sort-col` + scoped CSS), and the `cpu_core` → `cpu-core` cell
  desync was fixed so "Core" highlights the real core column.
- **Type the fan cap with the keyboard.** The cap input no longer rewrites its own
  value on every keystroke (which erased partial numbers like `4500`); it commits on
  `change`/blur with clamping intact. Same fix for the per-fan inputs.

### Added

- **Main process table is sortable** (CPU / RAM / Core / Name), reusing the existing
  `#allprocs` sort pattern.
- **Overlay temps colored by level.** Temperatures use the dashboard's thresholds
  (passed main→overlay via `pushOverlayConfig`), labels are legible light-gray, and
  the numbers are larger. Degrades to static colors if thresholds are absent.
- **Settings split into CONFIGURATION and ALERTS / THRESHOLDS.** New `#config-modal`
  groups language, appearance (mode/theme/size, moved out of the old theme modal),
  autostart and notifications; the alerts modal now holds only thresholds + colors.
  Tools menu is `Power · Overlay · Alerts · Configuration`.
- **System tray + real Quit (Steam-style).** Closing the window minimizes to tray
  (backend stays SIGSTOP-suspended); a tray menu and a **Quit** item in the System
  menu fully quit — closing the overlay and killing the backend.
- **One dashboard button.** Layout and edit-mode merged into a single `#dash-btn`
  with the edit-mode toggle inside the dashboard modal.
- **Power button** now carries the neon accent matching the Tools toggle.
- **Roadmap: aligned, multilingual, competitive.** Timeline titles align in one
  column (grid layout); content is translatable in all 8 languages and re-renders on
  language change; phases reframed as the launch-oriented P0–P3 roadmap, with
  `docs/roadmap.md` synced.

## 15.0.0 — 2026-06-20

### Fixed

- **Per-profile fan caps now persist independently.** Setting a different RPM cap
  for Saver / Balanced / Performance no longer collapses all three to the last one
  saved. The global `cap_rpm` mirror (the contamination source) was removed; each
  profile keeps its own cap. Editing several profiles and saving once now persists
  them all in a single privileged step.

### Added

- **Guardian Gaming: configurable fan cap.** A "Gaming cap (RPM)" field (default
  = measured maximum) lets fans climb above the normal cap while gaming, enforced by
  the fan service only when the guardian is in active Gaming mode (decoupled, no extra
  password prompt).
- **Overlay redesign.** New default is a thin single **row** anchored **top-center**
  (with box mode still available); new **top-center / center / bottom-center**
  positions; the overlay now follows the active theme accent; the cryptic "AVG" label
  was clarified (CPU shows average-of-cores temperature + package watts).
- **Full internationalization.** The whole UI — Fans modal, modal titles, tooltips,
  toasts and newly generated events — now translates across all 8 languages; the
  backend re-localizes new events when the UI language changes.

### Changed

- **Maintenance/Settings cleanup.** The duplicate "Update" button was removed from the
  System menu (it lives in **Maintenance** now: Update / Reinstall-Repair / Uninstall);
  the uninstall button is visually uniform with the others; "Alerts" became
  **"Configuration"** grouping autostart, notifications, thresholds and colors.
- **README**: one-line install and one-line uninstall up top, with a clear note about
  what the single sudo step does.

## 14.0.0 — 2026-06-20

### Added

- **Guardian modes: Protection and Gaming.** Gaming keeps fans-first only and
  never trims Dynamic Boost/PL2, so there is no thermal throttling while you
  play (high ceilings, 95 °C CPU / 87 °C GPU). Protection keeps the previous
  conservative power-cutting behaviour. Selectable from the Guardian panel.
- **Autostart (minimized).** Optional "start with the system" setting that adds
  an XDG autostart entry launching the app minimized. The Python backend stays
  frozen (SIGSTOP, 0 % CPU) until you open the window, so it does not steal
  performance.
- **One-line install / uninstall.** `bash install.sh` does all user-level setup
  without sudo, creates a desktop shortcut, and only then — after printing
  exactly what it needs — asks once for sudo for the optional system
  integration. `bash uninstall.sh [--purge]` removes everything (configs kept by
  default). In-app **Maintenance** wizard for update / reinstall / uninstall.
- **Fan curve editor: hover tooltips** showing °C / % on each point (also while
  dragging) and a sticky "unsaved changes — scroll down to SAVE & APPLY" banner
  that jumps to the save button.

### Changed

- **Single folder.** Fan/profile scripts and their systemd units moved from the
  separate `~/Rog-Monitor-Scripts` into the main repo (`scripts/`, `systemd/`),
  so everything ships and uninstalls from one place.
- Profile selection no longer reverts: once the system confirms (busctl
  read-back) the chosen profile stays highlighted regardless of stream lag.

### Fixed

- **No more profile drift / battery-boot brick.** The automatic profile switch
  by power source (`rog-power-source` + udev rule) is now opt-in and no longer
  installed/enabled by default. Disable it on an existing system with
  `sudo bash scripts/rog-monitor-safe-mode.sh no-auto-profile`. GPU mode is
  never changed automatically.
- **Terminal UI** no longer breaks on mouse-wheel/scroll/zoom/resize (SIGWINCH
  refresh + robust SGR mouse drain) and exits cleanly ("Saliendo…", no
  tracebacks).

### Removed

- Dead `src/legacy/` module. Internal multi-agent handoff docs are no longer
  tracked in git (kept locally, ignored).

## 13.1.0 — 2026-06-18

### Added

- Unified **Guardian** tab in the Power Center for CPU and GPU thermal ceilings.
- Smart guardian backend with separate CPU/GPU ceilings, fan-first response,
  then conservative Dynamic Boost / PL2 reductions when temperatures stay high.
- Estimated hourly energy cost in the guardian panel using live CPU/GPU watts
  and a configurable electricity price.
- Model/SKU search in the Advanced documentation panel.
- Safe recovery script:
  `sudo bash scripts/rog-monitor-safe-mode.sh disable`.
- `SECURITY.md` with privileged-action scope, hardware safety rules and TTY
  recovery commands.

### Changed

- Removed the old GPU-only guardian block from the GPU tab; GPU now keeps GPU
  tuning controls, while automation lives under Guardian.
- The guardian does not apply GPU core or memory clock offsets automatically.
- Public docs were reduced to generic open-source documentation. Private/local
  calibration belongs in `~/.config/rog-monitor/device.json`.
- The systemd guardian unit allows writing the UI state JSON so the app can show
  live guardian status.

### Fixed

- CPU/GPU/Guardian Power Center tabs now share the same neon active state.
- The guardian service no longer crash-loops when publishing state from a
  systemd service.
- Public runtime files no longer include local machine names, personal names or
  home paths.

## 13.0.0 — 2026-06-18

### Added

- Safer Power Center controls with visible change summaries and double consent
  for advanced ranges.
- Advanced vendor/component documentation panel using official vendor links.
- Game session and benchmark improvements: summaries, comparisons, cost notes
  and clearer charts.
- Full process list modal and per-core CPU details.

### Fixed

- Profile selection no longer bounces visually while waiting for system
  confirmation.
- GPU mode changes are manual only; automatic AC/battery and boot paths no
  longer switch graphics mode.

## 12.0.0 — 2026-06-17

### Added

- Fan curves by profile, fan caps and guardian state JSON.
- Expanded themes, dashboard polish and multi-language UI coverage.

### Fixed

- Guardian hysteresis now cools down gradually instead of dropping fan
  aggression too quickly.
- Benchmark summaries handle larger JSON payloads.

## 11.0.0 — 2026-06-16

### Added

- Smarter fan behavior based on load, temperature and cooldown.
- Game session recording and comparison.
- Dashboard editing mode and improved theme system.

## 10.0.0 — 2026-06-15

### Added

- Multi-language desktop UI.
- Power Center foundation for PL1, PL2, Dynamic Boost, GPU thermal ceiling and
  GPU clock offset controls where supported.
- First version of the thermal guardian.
