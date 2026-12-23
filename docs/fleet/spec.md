# Fleet specification (remote monitoring over SSH)

Status: sprint F1 (the safe core, `src/rog_monitor/fleet.py`) and sprint F2 (connections,
`fleet_runner.py`; the collector, `fleet_collector.py`; the TUI view, `fleet_tui.py`;
the commands, `fleet_cli.py`), sprint F3 (alarms, `fleet_alarms.py`) and sprint F4 (the
basic mode without Python, `fleet_basic.py`, and the 50-server benchmark) and sprint F5 (the
desktop app's Servers view, `fleet_json.py`, `desktop/fleet-stream.js`,
`desktop/src-tauri/src/fleet.rs`, `desktop/renderer/fleet-view.js`) are done.

## Using it

```
monitor --fleet-add "Ubuntu casa" ubuntu@192.168.1.20          # default key / ssh-agent
monitor --fleet-add "AWS db" ubuntu@ec2-1-2-3-4.compute.amazonaws.com --fleet-key ~/.ssh/aws.pem
monitor --fleet                                                 # the view
monitor --fleet-list
monitor --fleet-remove "AWS db"                                 # also forgets its host key
monitor --fleet-alarm "AWS db" disk 80                          # this server's disk alarm at 80 %
monitor --fleet-alarm "AWS db" temp off                         # no temperature alarm for it
monitor --fleet-alarm "AWS db" disk default                     # back to the fleet default
```

In the view: arrows (or h j k l) move, Enter opens a server (CPU, RAM, disks, top
processes), `a` on a new server shows its fingerprint (y accepts, n cancels), `r` tries
again, `m` silences a server (1 h, 8 h, until 9:00 tomorrow, off), Esc, space or a
right click go back, `q` quits.

## In the desktop app

The **Servers** page in the sidebar shows the same fleet as cards, three per row: state, CPU, RAM, fullest disk,
hottest sensor, load, uptime, active alarms and, for a server you click, its disks and top processes.
Each card has **Retry** (for a server that is not online) and **Silence** (1 h, 8 h, until
9:00 tomorrow, off). **Add server** asks for a name, the address and an optional key file, and runs the same checked
`monitor --fleet-add`. Checking a new host key stays in the terminal (`monitor --fleet`, then `a`), so the app never
accepts a key for you.

Behind it, both shells (Electron `fleet-stream.js`, Tauri `fleet.rs`) start
`python -m rog_monitor --fleet-json --interval 2` only while the view is open and stop it when
it closes or the app quits (closing its stdin stops every SSH link). Each stdout line is
`{"schema": 1, "t": …, "servers": [...]}` built only from checked fields (`fleet_json.py`); the
shells check its shape again (4 MiB a line, 500 servers) and accept only two stdin commands,
`{"cmd": "retry" | "silence", "alias": "…"}`.

## Alarms

Each server can change any of these in its `alarms` object; `null` turns one off.

| Alarm | Default | Range |
|---|---|---|
| `cpu` (%) | 95 | 1 to 100 |
| `ram` (%) | 90 | 1 to 100 |
| `disk` (fullest disk, %) | 90 | 1 to 100 |
| `temp` (hottest sensor, °C) | 90 | 1 to 130 |
| `load` (1 min) | off | 0.1 to 1000 |
| `down_min` (minutes unreachable) | 5 | 1 to 1440 |

- A value must stay at or over its threshold for **2 minutes** before it fires, so a
  short spike says nothing.
- It fires **once per episode**: one desktop notification (`notify-send` where there is
  one) and a red `⚠` line on the card. The episode ends when the value drops 5 points
  (°C or %) below the threshold, or 10 % for load, so a value at the edge does not fire
  again and again.
- A server that stays unreachable (or refuses the key, or has no Python) fires after its
  `down_min`; a changed host key fires at once.
- `m` silences a server: no notifications until the time is up, but its card keeps the
  `⚠` line. Silences last while the view is open.
- Only values from an online server count; a missing value never fires.

## The collector

Built locally by `fleet_collector.build()` from the running package plus the pure-Python
Rich, markdown-it, mdurl and Pygments it already has (with their licence folders): no
network. Every entry gets the same date (1980-01-01) and mode and the names are sorted;
the files' own times and the local time zone are never used, so the same sources always
give the same bytes and SHA-256. On each connection:

1. `python3 -c CHECK .cache/rog-monitor/rog-monitor.pyz` prints the server's Python version
   and the copy's SHA-256 (or `missing`). With no Python 3.10+ the server goes to the basic
   mode below and nothing is copied.
2. Only if the hash differs: `sh -c 'umask 077 && mkdir -p … && cat > ….$$.part && mv -f …'`
   with the file on stdin, then the check again; a mismatch is `error`.
3. The stream command below.

### Basic mode (no Python 3.10+ on the server)

`fleet_basic.SCRIPT` is a POSIX `sh` + `awk` loop sent as the remote command (`sh -c SCRIPT
rog-basic INTERVAL`, interval clamped to 0.5–60 s). It only reads `/proc/stat`,
`/proc/meminfo`, `/proc/loadavg`, `/proc/uptime`, `/proc/cpuinfo`, `df -P -k` (real `/dev`
filesystems), the hottest `hwmon` sensor and `ps -eo pid=,rss=,comm=`, and prints a schema-1
line with `"mode": "basic"`: CPU, RAM, load, uptime, disks, temperature when the kernel has
one, and the top 8 processes by memory. The card says "basic mode (no Python)". Tested on
`bash` and `dash`; about 800 bytes a line. It works on any Linux server with a shell; if
even that fails the state is `no_python`.

### Performance

`tests/test_fleet_perf.py` starts 50 servers (fake `ssh`, real processes and pipes), each
sending a full snapshot every 0.5 s, four times the real 2 s rate. All 50 were online in
about 2 s and the client used about 3% of one core, so under 1% at the real rate.

At most 16 servers prepare at the same time (`Fleet(max_opening=16)`). Decision record:
[ADR-0008](../adr/0008-fleet-over-ssh.md). Security: [security.md](security.md).

## Files

| File | Content | Mode |
|---|---|---|
| `~/.config/rog-monitor/fleet.json` | `{"version": 1, "servers": [...]}` | 0600 |
| `~/.config/rog-monitor/fleet_known_hosts` | OpenSSH known_hosts lines the user accepted | 0600 |

A server entry:

```json
{"alias": "AWS db", "host": "ec2-1-2-3-4.compute.amazonaws.com", "user": "ubuntu",
 "port": 22, "identity": "~/.ssh/aws.pem", "tags": ["prod", "aws"]}
```

- `alias`: 1 to 64 characters, no control characters, unique (case-insensitive).
- `host`: an IPv4/IPv6 address or a host name of letters, digits, `.`, `-`, `_`; it can
  never start with `-`.
- `user`: letters, digits, `.`, `-`, `_`, up to 32, not starting with `-` or `.`.
- `port`: integer 1 to 65535, default 22.
- `identity`: optional path to the private key; only the path is stored.
- `tags`: up to 16 short labels.
- There is no password field. An unknown field (a `password`, for example) is dropped
  on load and never written back.

A missing or corrupt file is an empty fleet; a broken entry is skipped and the others
still load.

## The command

```
ssh -T [-i KEY -o IdentitiesOnly=yes]
    -o BatchMode=yes -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile=FLEET_KNOWN_HOSTS -o UpdateHostKeys=no
    -o ForwardAgent=no -o ForwardX11=no -o ClearAllForwardings=yes
    -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o LogLevel=ERROR
    -p PORT -l USER -- HOST
    'python3 .cache/rog-monitor/rog-monitor.pyz --json-stream --interval 2 --no-gpu'
```

Arguments are passed as a list (no local shell). The remote words are quoted with
`shlex.join` for the remote shell. Host keys for the first connection come from
`ssh-keyscan -T 5 -p PORT -- HOST`.

## States of a server

| State | When | Retried by itself |
|---|---|---|
| `connecting` | `ssh` started, no snapshot yet | |
| `online` | snapshots arriving | |
| `unreachable` | exit 255 for network reasons (refused, timeout, DNS, dropped) | yes: 2, 4, 8 s… up to 5 min |
| `host_key_unknown` | first connection, the key is not in our known_hosts | no: the user checks the fingerprint |
| `host_key_changed` | "REMOTE HOST IDENTIFICATION HAS CHANGED" | no: red warning |
| `auth_failed` | "Permission denied": the key is not on the server (or it wants a password) | no |
| `no_python` | not even the basic mode could start (no `sh` or `/proc`) | no |
| `error` | anything else | yes |

## What a server sends

One JSON object per line, schema 1, the same as `--json-stream` locally. Each line is
checked before use: at most 1 MiB, valid JSON, no `NaN` or `Infinity`, `schema == 1`.
Card values are numbers or nothing; text is cleaned of control characters (terminal
escapes) and cut to 80 characters.

The card of a server: `cpu` (%), `ram` (%), `disk` (fullest disk, %), `temp` (highest of
CPU package, CPU max, GPU and disks, °C), `load` (1 min), `uptime_h`, `model`, `version`.
