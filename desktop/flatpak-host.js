'use strict';
// Opt-in bridge from the Flatpak sandbox to the host (docs/FLATPAK.md). Same rules as
// src/rog_monitor/flatpak_host.py.
//
// By default the Flatpak only monitors. After
//   flatpak override --user --talk-name=org.freedesktop.Flatpak io.github.marshallgomez1103.RogMonitor
// and only inside a Flatpak, host commands (pkexec, busctl, supergfxctl) go through
// `flatpak-spawn --host`, and the root-owned helpers in /usr/local/libexec/rog-monitor are
// checked on the HOST (inside the sandbox /usr is the runtime). Without the override
// nothing changes.
const fs = require('fs');
const { spawnSync } = require('child_process');

const FLATPAK_INFO = '/.flatpak-info';
const SPAWN = '/usr/bin/flatpak-spawn';
const BUS_NAME = 'org.freedesktop.Flatpak';
const POLICIES = new Set(['talk', 'own']); // "see" only lists the name

// Value of `key` in `[section]` of an INI text, or null.
function iniValue(text, section, key) {
  let inSection = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const head = /^\[(.+)\]$/.exec(line);
    if (head) { inSection = head[1] === section; continue; }
    if (!inSection) continue;
    const eq = line.indexOf('=');
    if (eq > 0 && line.slice(0, eq).trim() === key) return line.slice(eq + 1).trim();
  }
  return null;
}

function bridgeEnabled(env = process.env, infoPath = FLATPAK_INFO, fsImpl = fs) {
  if (!env.FLATPAK_ID) return false;
  let text;
  try { text = fsImpl.readFileSync(infoPath, 'utf-8'); } catch (_) { return false; }
  return POLICIES.has(iniValue(text, 'Session Bus Policy', BUS_NAME) || '');
}

// { cmd, args } to run on the host when `bridge` is on, else unchanged.
function hostArgv({ cmd, args = [] }, bridge) {
  return bridge ? { cmd: SPAWN, args: ['--host', cmd, ...args.map(String)] } : { cmd, args: args.map(String) };
}

// existsSync / readFileSync / statSync of HOST paths, for priv.resolveHelper's fsImpl.
// Only fixed commands (test, cat, stat) with the path as a separate argument.
function hostFs(spawnSyncImpl = spawnSync, timeout = 5000) {
  const call = (argv) => spawnSyncImpl(SPAWN, ['--host', ...argv], { encoding: 'utf-8', timeout });
  return {
    existsSync(p) {
      const r = call(['/usr/bin/test', '-e', String(p)]);
      return !r.error && r.status === 0;
    },
    readFileSync(p) {
      const r = call(['/usr/bin/cat', '--', String(p)]);
      if (r.error || r.status !== 0) throw new Error(`cannot read ${p} on the host`);
      return r.stdout;
    },
    statSync(p) {
      const r = call(['/usr/bin/stat', '-L', '-c', '%u %f', '--', String(p)]);
      const parts = String(r.stdout || '').trim().split(/\s+/);
      if (r.error || r.status !== 0 || parts.length !== 2) throw new Error(`cannot stat ${p} on the host`);
      const uid = Number.parseInt(parts[0], 10);
      const mode = Number.parseInt(parts[1], 16);
      if (!Number.isInteger(uid) || !Number.isInteger(mode)) throw new Error(`cannot stat ${p} on the host`);
      return { uid, mode };
    },
  };
}

module.exports = { FLATPAK_INFO, SPAWN, BUS_NAME, iniValue, bridgeEnabled, hostArgv, hostFs };
