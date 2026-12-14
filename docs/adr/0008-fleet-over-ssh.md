# ADR-0008: Watching other machines over SSH (the fleet)

- Status: **accepted** on 2026-12-14 (sprint F1 of the fleet plan).
- Applies to: `src/rog_monitor/fleet.py` and the fleet views built on it.
- Spec: [`docs/fleet/spec.md`](../fleet/spec.md). Threat model: [`docs/fleet/security.md`](../fleet/security.md).

## Context

The owner wants to watch headless servers (Ubuntu Server 24.04, virtual machines,
cloud instances), many at once, from the same app: CPU, RAM, disks, temperatures,
processes and per-server alarms. Those servers are often not his, so nothing may be
installed as root and no port may be opened.

## Decision

1. **No agent, the system `ssh`.** Rog-Monitor starts the OpenSSH client that the
   system already has (Linux, macOS, Windows 10+). It inherits `~/.ssh/config`,
   `ssh-agent`, hardware keys, jump hosts and certificates. No SSH library is added
   ([ADR-0002](0002-no-new-dependencies.md) holds).
2. **The collector is Rog-Monitor itself.** The portable `rog-monitor.pyz` built by CI
   is copied to `~/.cache/rog-monitor/` of the SSH user, checked by SHA-256, and run
   as `python3 rog-monitor.pyz --json-stream`. Its schema-1 snapshots are the ones the
   app already reads ([ADR-0004](0004-ndjson-schema-versioning.md)). A server without
   Python gets a small fixed `/proc` reader (sprint F4).
3. **Read-only in version 1.** No process is ended, no setting is changed remotely.
4. **Keys only, strict host keys.** `BatchMode=yes` with password and keyboard prompts
   off; `StrictHostKeyChecking=yes` against Rog-Monitor's own
   `~/.config/rog-monitor/fleet_known_hosts`. A new key is accepted only after the user
   compares its SHA256 fingerprint; a changed key stops that server and is never
   accepted by itself.

## Consequences

- One `ssh` process per server; connection sharing and a cap on connections opening at
  once keep 50 servers cheap (sprint F4 measures it).
- What needs root on the server (full SMART) shows as unavailable; `sudo` is never asked.
- The fleet does not touch fan control, the privileged helper or anything on the local
  machine beyond its two files in the config folder.
