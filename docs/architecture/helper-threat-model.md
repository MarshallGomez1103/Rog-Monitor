# Root Helper Threat Model (`rog-helperd`)

- **Reader:** security reviewers and contributors.
- **Decision supported:** whether the resident root helper daemon (`scripts/rog-helperd.py`) preserves the privilege boundary defined in [ADR-0001](../adr/0001-privilege-boundary.md) and what controls must be maintained when modifying clients, polkit rules, or helpers.

## 1. Architecture and Privilege Boundary

`rog-helperd.py` replaces per-action `pkexec` spawns with a socket-activated root daemon for three frequent hardware actions (`rog-ctl.sh`, `apply-power-control.sh`, `apply-gpu-clocks.sh`), while keeping `rog-ctl.sh fans-restart`, `calibrate-fans.sh`, `enable-asusd.sh`, `rog-monitor-safe-mode.sh`, and `install-system.sh` on direct `pkexec` or explicit `sudo`.

```mermaid
flowchart LR
  subgraph US["User Session (unprivileged UID)"]
    C1["Desktop / TUI Clients<br/>desktop/helper-client.js, helperd.rs, helper_client.py<br/>Allowlist & arg validators (priv.js / privb.rs)"]
  end

  subgraph IPC["Local Socket Boundary"]
    S["/run/rog-monitor/helper.sock<br/>systemd AF_UNIX stream (mode 0666)<br/>1 JSON line <= 64 KiB in / <= 4 MiB out"]
  end

  subgraph RD["Root Daemon (systemd: rog-monitor-helper.service)"]
    D["scripts/rog-helperd.py<br/>python3 -I -S (stdlib only, idle exit 120 s)<br/>SO_PEERCRED + /proc/<pid>/stat + 3-helper allowlist"]
    PK["/usr/bin/pkcheck<br/>Polkit authorization (--process pid,start,uid)"]
  end

  subgraph RH["Root-Owned Helpers (/usr/local/libexec/rog-monitor/, root:root 0755)"]
    H1["rog-ctl.sh (timeout 120 s)<br/>+ rog-amdgpu.sh"]
    H2["apply-power-control.sh (timeout 60 s)<br/>Clamps to sysfs min/max"]
    H3["apply-gpu-clocks.sh (timeout 60 s)<br/>-> rog-py.sh (python3 -I) -> gpu_clocks.py"]
  end

  C1 -->|"JSON line (AF_UNIX)"| S
  S -->|"LISTEN_FDS=1 (accept, max 4)"| D
  D -->|"subprocess.run (no shell)"| PK
  D -->|"exec argv (fixed PATH/LANG/PKEXEC_UID)"| H1
  D -->|"exec argv (fixed PATH/LANG/PKEXEC_UID)"| H2
  D -->|"exec argv (fixed PATH/LANG/PKEXEC_UID)"| H3
```

Unprivileged clients run pre-flight checks (`desktop/priv.js`, `desktop/src-tauri/src/privb.rs`) verifying `VERSION` match and `root:root` non-group/world-writable permissions on `/usr/local/libexec/rog-monitor/` before using either the socket or `/usr/bin/pkexec`. When `/run/rog-monitor/helper.sock` is unavailable or fails before a request completes, clients fall back to `/usr/bin/pkexec` with absolute helper paths; a polkit denial (`denied`) is returned directly and never retried.

## 2. Trust Boundaries

| Boundary | Crossing | Untrusted side | Enforcement |
| --- | --- | --- | --- |
| **TB-1: Session -> Socket** | Local processes connect to `/run/rog-monitor/helper.sock` (`SocketMode=0666`) | Any local UID, raw JSON line bytes, `helper`, `args` | Kernel `SO_PEERCRED` (`pid`, `uid`, `gid`), 10 s read timeout, 64 KiB request cap, strict JSON schema and allowlist |
| **TB-2: Daemon -> Polkit** | `rog-helperd.py` invokes `/usr/bin/pkcheck` | Caller identity claim | Kernel `SO_PEERCRED` + `/proc/<pid>/stat` field 22 start time passed via `--process pid,start,uid`; out-of-process `polkitd` policy evaluation |
| **TB-3: Daemon -> Root Helpers & Kernel** | `rog-helperd.py` executes `/usr/local/libexec/rog-monitor/<helper>` | Caller-supplied `args` list | `lstat` regular-file + UID 0 + non-writable checks; direct `argv` (`shell=False`); fixed `HELPER_ENV`; per-helper argument validation and firmware clamping |
| **TB-4: User Repo / Home <-> Installed Root Tree** | `scripts/install-system.sh` (explicit `sudo`/`pkexec`) | User-writable git clone and `~/.config/rog-monitor/` | Installed copies under `/usr/local/libexec/rog-monitor/` and `/usr/local/lib/rog-monitor/` are `root:root`; root Python runs with `python3 -I -S` |

## 3. Assets

- **Firmware and hardware controls:** ASUS armoury power/thermal limits (`/sys/class/firmware-attributes/asus-armoury/attributes/*`), AMD DRM power caps and performance levels (`/sys/class/drm/cardN/`), NVIDIA NVML GPU core/memory clock offsets, and persistent battery charge limits (`/etc/rog-monitor/battery.conf`).
- **Privileged systemd units:** `rog-thermal-guardian.service` drop-in (`override.conf`), `rog-profile-sync.service`, and `rog-battery-limit.service`.
- **Root code and polkit policy integrity:** `/usr/local/libexec/rog-monitor/*`, `/usr/local/lib/rog-monitor/rog_monitor/*`, `/usr/share/polkit-1/actions/org.rogmonitor.helpers.policy`, and optional `/etc/polkit-1/rules.d/49-rog-monitor.rules`.
- **Storage metadata:** SMART health data read via `smartctl` for `/dev/nvme*n*` and `/dev/sd*`.
- **Daemon availability:** `rog-monitor-helper.service` responsiveness within the 4-slot concurrency budget.

## 4. STRIDE Threat Analysis and Code Mitigations

| Category | Threat | Mitigation in code | Source reference |
| --- | --- | --- | --- |
| **Spoofing** | Local process impersonates another user or PID over `0666` socket | Kernel-enforced `SO_PEERCRED` (`getsockopt(SOL_SOCKET, SO_PEERCRED)`) extracts `(pid, uid, gid)`; `start_time()` reads field 22 of `/proc/<pid>/stat` (anchored after last `)` to block `comm` spoofing); both are passed to `/usr/bin/pkcheck --process <pid>,<start>,<uid>` | `scripts/rog-helperd.py` (`peer_cred`, `start_time`, `pkcheck_argv`) |
| **Spoofing** | Spoofed or user-controlled polkit target program | `pkcheck` receives `--detail program <abs_path>` for the verified `/usr/local/libexec/rog-monitor/<helper>` path; `polkit/org.rogmonitor.helpers.policy` pins `exec.path` and `polkit/49-rog-monitor.rules` compares `program` (normalizing `/var/usrlocal/` symlink on Fedora Atomic) | `scripts/rog-helperd.py` (`action_for`, `pkcheck_argv`), `polkit/org.rogmonitor.helpers.policy`, `polkit/49-rog-monitor.rules` |
| **Tampering** | Path traversal or execution of arbitrary binary/symlink | Strict 3-helper allowlist `HELPERS` (`rog-ctl.sh`, `apply-power-control.sh`, `apply-gpu-clocks.sh`) checked in `parse_request()`; `helper_path()` uses `os.lstat()` requiring `S_ISREG` (rejects symlinks), `st_uid == 0`, executable by owner, and `0` group/world write bits; `systemd` runs `python3 -I -S` | `scripts/rog-helperd.py` (`HELPERS`, `parse_request`, `helper_path`), `systemd/rog-monitor-helper.service` |
| **Tampering** | Command/argument injection or environment hijacking (`PATH`, `PYTHONPATH`, `ROG_DRM_DIR`) | `subprocess.run([path, *args], ...)` uses `shell=False` (default) with `stdin=DEVNULL` and fixed `HELPER_ENV` (`PATH`, `LANG`, `PKEXEC_UID=str(uid)`). `parse_request()` enforces string-only `args` (`<= 32` items, `<= 512` chars each, no `\x00`). Helpers re-validate typed arguments (regex/int ranges/enums), `rog-ctl.sh` unsets `ROG_DRM_DIR` before `rog-amdgpu.sh`, `apply-power-control.sh` clamps to sysfs `min_value..max_value`, and `apply-gpu-clocks.sh` clamps twice (bash + `rog-py.sh` `python3 -I` + NVML) | `scripts/rog-helperd.py` (`HELPER_ENV`, `parse_request`, `handle`), `scripts/rog-ctl.sh`, `scripts/apply-power-control.sh`, `scripts/apply-gpu-clocks.sh`, `scripts/rog-py.sh`, `desktop/priv.js`, `desktop/src-tauri/src/privb.rs` |
| **Repudiation** | Privileged calls without attribution or audit trail | `pkcheck` records polkit authorization decisions per `(pid, start, uid)` and action ID in system/polkit logs; systemd journal records service start/stop; `PKEXEC_UID` is propagated to the executed helper | `scripts/rog-helperd.py` (`authorize`, `handle`), `systemd/rog-monitor-helper.service` |
| **Information Disclosure** | Error messages leak internal `/proc`, `pkcheck` internals, or stack traces | `parse_request()` returns fixed error strings (`request too large`, `not JSON`, `not an object`, `helper not allowed`, `bad args`) without echoing raw payloads; `start_time()` failure returns `"caller is gone"`; `pkcheck` `stderr` is captured in `subprocess.PIPE` and discarded (`"not authorized (<reason>)"`); socket `OSError` in `serve_one()` returns no traceback | `scripts/rog-helperd.py` (`parse_request`, `authorize`, `handle`, `serve_one`) |
| **Information Disclosure** | Unauthorized SMART read or privilege bypass across seats/SSH | `org.rogmonitor.helpers.policy` sets `<allow_any>no</allow_any>` and `<allow_inactive>auth_admin</allow_inactive>`; `49-rog-monitor.rules` requires `subject.local && subject.active && subject.isInGroup("rog-monitor")`; `rog-ctl.sh smart-json` restricts paths to `^/dev/(nvme[0-9]+n[0-9]+|sd[a-z]+)$` | `polkit/org.rogmonitor.helpers.policy`, `polkit/49-rog-monitor.rules`, `scripts/rog-ctl.sh` |
| **Denial of Service** | Unbounded payload, hung helper, stalled socket, or idle root daemon footprint | `MAX_REQUEST = 64 * 1024`, `read_line()` stops after `MAX_REQUEST` or newline, `conn.settimeout(10)` limits client read stall, client `MAX_REPLY = 4 MiB`, `MAX_CLIENTS = 4` (`BoundedSemaphore`), `pkcheck` timeout `600` s, per-helper timeouts (`120` s / `60` s -> exit code `124`), and `IDLE_EXIT_S = 120` s auto-exit when `active == 0` | `scripts/rog-helperd.py` (`MAX_*`, `IDLE_EXIT_S`, `read_line`, `Server`), `desktop/helper-client.js`, `desktop/src-tauri/src/helperd.rs`, `src/rog_monitor/helper_client.py` |
| **Elevation of Privilege** | Expanding root surface or bypassing password prompts | Daemon accepts only the 3 `auth_admin_keep` helpers (never `calibrate-fans.sh`, `enable-asusd.sh`, `rog-monitor-safe-mode.sh`, or `install-system.sh`); `NoNewPrivileges=yes` and `PrivateTmp=yes` set on `rog-monitor-helper.service`; fallback to `org.freedesktop.policykit.exec` when policy file is absent | `scripts/rog-helperd.py` (`HELPERS`, `action_for`), `systemd/rog-monitor-helper.service`, `polkit/org.rogmonitor.helpers.policy` |

## 5. Residual Risks

- **Local DoS against the 4-client pool (`SocketMode=0666`, `MAX_CLIENTS=4`):** Any local process can hold up to 4 connections for 10 s (`conn.settimeout(10)`) or trigger slow interactive `pkcheck` prompts (`timeout=600` s), causing new socket requests to be dropped immediately (`slots.acquire(blocking=False)`). Clients fall back to `pkexec` on socket failure before response, mitigating total lockout at the cost of prompt latency.
- **PID reuse race between `SO_PEERCRED` and `/proc/<pid>/stat`:** If a caller connects and terminates before `start_time(pid)` opens `/proc/<pid>/stat`, normally `OSError` yields `"caller is gone"`, though rapid PID reuse remains theoretically possible because `pkcheck` consumes `(pid, start_time, uid)` rather than a `pidfd`.
- **Direct socket access vs. client-side exclusions:** Clients exclude `rog-ctl.sh fans-restart` from the daemon (`eligible()`), but `scripts/rog-helperd.py` itself allows `rog-ctl.sh` with any args that `rog-ctl.sh` accepts (still gated by `pkcheck` on `org.rogmonitor.ctl`).
- **Authorized helper output and `OSError` propagation:** Once polkit authorizes a call, `handle()` returns helper `stdout`/`stderr` and, on spawn `OSError`, `str(e)` (`code: 126`) to that caller.
- **Opt-in passwordless rule scope:** When `install-system.sh --passwordless` is enabled, any process running as a `rog-monitor` group member in the local active session can run the three helpers without a password prompt (mitigated by per-helper argument allowlists and clamping; documented in [SECURITY.md](../../SECURITY.md)).
- **Conservative systemd sandboxing:** `rog-monitor-helper.service` sets `NoNewPrivileges=yes` and `PrivateTmp=yes`, omitting `ProtectSystem=strict` and `ProtectHome=true` because helpers legitimately write `/sys`, `/etc/rog-monitor`, and `/etc/systemd/system`, and run `systemctl`.

## 6. Verification Reference

- **Daemon & packaging unit/integration suite:** `tests/test_helperd.py` verifies `parse_request` allowlist and size/count/null-byte bounds, parity with `polkit/org.rogmonitor.helpers.policy`, `desktop/helper-client.js`, and `desktop/src-tauri/src/helperd.rs`, `helper_path` ownership/mode/symlink rejection, `/proc/<pid>/stat` parsing, `handle()` fixed environment and polkit denial handling, `--test` socket round-trip and idle exit, Python client fallbacks, and systemd/installer/safe-mode packaging references.
- **Client privilege & IPC suites:** `desktop/test/priv.test.js`, `desktop/test/helper-client.test.js`, and Rust unit tests in `desktop/src-tauri/src/privb.rs` and `desktop/src-tauri/src/helperd.rs`.
- **Input fuzzing suite:** `tests/test_helperd_fuzz.py` (companion stdlib seeded fuzzing suite for `parse_request`, `serve_one()` socket framing, and argument-validation bounds without root).
- **CI integration:** `.github/workflows/security.yml` runs `tests/test_helperd*.py`, CodeQL, dependency review, `pip-audit`, `npm audit --omit=dev`, `cargo audit`, and SPDX dependency inventory generation.
