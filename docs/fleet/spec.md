# Fleet specification (remote monitoring over SSH)

Status: sprint F1 (the safe core) is in `src/rog_monitor/fleet.py`, tested by
`tests/test_fleet_core.py`. The views come in later sprints. Decision record:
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
| `no_python` | exit 127, or the collector is missing | no (sprint F4 adds the basic mode) |
| `error` | anything else | yes |

## What a server sends

One JSON object per line, schema 1, the same as `--json-stream` locally. Each line is
checked before use: at most 1 MiB, valid JSON, no `NaN` or `Infinity`, `schema == 1`.
Card values are numbers or nothing; text is cleaned of control characters (terminal
escapes) and cut to 80 characters.

The card of a server: `cpu` (%), `ram` (%), `disk` (fullest disk, %), `temp` (highest of
CPU package, CPU max, GPU and disks, °C), `load` (1 min), `uptime_h`, `model`, `version`.
