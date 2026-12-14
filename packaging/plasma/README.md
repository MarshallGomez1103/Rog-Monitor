# ROG Monitor — Plasma 6 widget

A small KDE Plasma 6 plasmoid that shows **CPU and GPU temperature, usage and the active
power profile**. In a panel it is a square with the CPU temperature on top and the GPU
temperature below; click it for a popup with usage and the profile.

It does not talk to the hardware itself. Every few seconds it runs the backend's one-shot
summary mode and parses the JSON:

```bash
monitor --json-summary
# {"schema": 1, "version": "22.0.0", "ts": ..., "cpu": {"temp": 62.0, "usage": 3.4, "level": "ok"},
#  "gpu": {"name": "...", "temp": 51.0, "usage": 2.0, "level": "ok"}, "profile": "performance"}
```

`level` uses the same thresholds as the app (Alerts → temperature colours, `temp_colors` in
the config): the number turns amber at the 2nd threshold and red at the 3rd, and a `!` mark
plus the words *hot* / *critical* in the tooltip and popup say the same thing without colour.
Everything else uses the Plasma theme's normal text colour.

## Requirements

* KDE Plasma **6.0 or newer** (uses `org.kde.plasma.plasma5support` for the `executable`
  data engine, shipped with Plasma 6).
* ROG Monitor installed for your user so that `monitor` works in a terminal
  (`bash scripts/install.sh` puts it in `~/.local/bin`).

## Install

From the repository root:

```bash
kpackagetool6 --type Plasma/Applet --install packaging/plasma
# later, after pulling a new version:
kpackagetool6 --type Plasma/Applet --upgrade packaging/plasma
```

Then right-click the panel → *Add Widgets…* → search for **ROG Monitor**.

Remove it with:

```bash
kpackagetool6 --type Plasma/Applet --remove io.github.marshallgomez1103.rogmonitor
```

## Settings

Right-click the widget → *Configure ROG Monitor…*

* **Command** — default `monitor --json-summary`. Plasma's session `PATH` often does not
  include `~/.local/bin`; if the widget says it could not read ROG Monitor, put the absolute
  path, e.g. `/home/<you>/.local/bin/monitor --json-summary`. Any command that prints the
  same JSON works (for example `env PYTHONPATH=/path/to/repo/src python3 -m rog_monitor --json-summary`).
* **Interval (s)** — default 5, between 2 and 60.

## Cost

Each refresh starts a short Python process (about 0.1 s of CPU and ~0.6 s wall time, most
of it a 0.5 s sleep that measures CPU usage between two reads). At the default 5 s that is
roughly 2 % of one core on average; 10 s halves it. Two refreshes never overlap, and a
refresh that hangs for more than 4 intervals is dropped and retried. The backend does not
wake a sleeping dGPU (the GPU shows `—` while it is suspended).

## Status

Tested here: the JSON contract (Python and Node tests on the same recorded fixture), the
pure display logic in `contents/ui/logic.js`, and QML syntax with `qmlformat`/`qmllint`
from Qt 6.4 (which cannot resolve the Plasma/Kirigami modules, so only syntax was checked).
**Not tested yet in a real Plasma 6 session** — please report layout or loading problems.
