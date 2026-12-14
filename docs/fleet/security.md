# Fleet security (threat model)

What the fleet protects, and how. The code is `src/rog_monitor/fleet.py`; each rule
has a test in `tests/test_fleet_core.py` whose name starts with `test_security_` or a
story id.

| Threat | Defence |
|---|---|
| A password typed into the app, stored or leaked | Keys only. `BatchMode=yes`, `PasswordAuthentication=no`, `KbdInteractiveAuthentication=no`. The server model has no password field; one in the file is dropped. |
| A fake server (man in the middle) on the first connection | `StrictHostKeyChecking=yes`. The app shows the SHA256 fingerprint from `ssh-keyscan`; the user compares it (for AWS, with the console's "Get system log") and accepts it by hand. |
| A server whose key changed | The connection stops, the card turns red ("the server's identity changed") and it is never retried or accepted by itself. |
| A host, user or key path that becomes an `ssh` option (`-oProxyCommand=…`) or shell code | Strict patterns, nothing may start with `-`, the host comes after `--`, arguments are a list with no local shell, the remote command is fixed in code and quoted. |
| Agent or X11 forwarding abused by a hostile server | `ForwardAgent=no`, `ForwardX11=no`, `ClearAllForwardings=yes`. |
| A compromised server sending huge or hostile data | 1 MiB per line, finite JSON only, schema check, numbers type-checked, text cleaned of control characters and cut, so it cannot crash the app or write escape codes to the terminal. |
| The fleet file read by other users | `fleet.json` and `fleet_known_hosts` are written atomically with mode 0600. |
| Too much power for the monitoring key | Version 1 is read-only and never asks for `sudo`. A dedicated user is recommended, and the key can be locked to the collector in the server's `~/.ssh/authorized_keys`: `restrict,command="python3 .cache/rog-monitor/rog-monitor.pyz --json-stream --interval 2 --no-gpu" ssh-ed25519 AAAA… rog-monitor`. The basic mode (no Python) runs a fixed read-only `sh` script from `fleet_basic.py` that only reads `/proc`, `df` and `ps`, writes nothing and takes the interval as its only argument; its lines go through the same checks. |

## Making a key (once)

```
ssh-keygen -t ed25519 -f ~/.ssh/rog-monitor
ssh-copy-id -i ~/.ssh/rog-monitor.pub ubuntu@your-server
```
