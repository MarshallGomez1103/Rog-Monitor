// desktop/start.sh picks the shell: Tauri when its release binary is built, Electron otherwise,
// ROG_SHELL=electron forces Electron and ROG_SHELL=tauri without a build fails. Each case runs a
// copy of start.sh in a temp tree with fake binaries (an existing node_modules dir skips npm).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const START = path.join(__dirname, '..', 'start.sh');

function fakeBin(file, name) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\necho "${name} $*"\necho "repo=\${ROG_REPO:-}"\n`, { mode: 0o755 });
}

function tree({ tauri = true, tauriExec = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-start-'));
  const desk = path.join(root, 'desktop');
  fs.mkdirSync(desk);
  fs.copyFileSync(START, path.join(desk, 'start.sh'));
  fakeBin(path.join(desk, 'node_modules', 'electron', 'dist', 'electron'), 'ELECTRON');
  if (tauri) {
    const bin = path.join(desk, 'src-tauri', 'target', 'release', 'rog-monitor');
    fakeBin(bin, 'TAURI');
    if (!tauriExec) fs.chmodSync(bin, 0o644);
  }
  return { root, desk };
}

function run(t, env = {}, args = ['--minimized']) {
  const env0 = { ...process.env };
  delete env0.ROG_SHELL;
  delete env0.ROG_REPO;
  const r = spawnSync('bash', [path.join(t.desk, 'start.sh'), ...args], {
    env: { ...env0, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000,
  });
  fs.rmSync(t.root, { recursive: true, force: true });
  return r;
}

test('a built Tauri binary is the default and gets the same args', () => {
  const t = tree();
  const r = run(t);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^TAURI --minimized$/m);
  assert.match(r.stdout, new RegExp(`^repo=${t.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.doesNotMatch(r.stdout, /ELECTRON/);
});

test('ROG_REPO set by the caller is kept', () => {
  const r = run(tree(), { ROG_REPO: '/opt/rog' });
  assert.match(r.stdout, /^repo=\/opt\/rog$/m);
});

test('ROG_SHELL=electron forces Electron even with Tauri built', () => {
  const t = tree();
  const r = run(t, { ROG_SHELL: 'electron' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`ELECTRON ${t.desk} --class=rog-monitor --name=rog-monitor --minimized`), r.stdout);
  assert.doesNotMatch(r.stdout, /TAURI/);
});

test('without a Tauri build it falls back to Electron', () => {
  const t = tree({ tauri: false });
  const r = run(t);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(`ELECTRON ${t.desk} --class=rog-monitor --name=rog-monitor --minimized`), r.stdout);
});

test('a Tauri file that is not executable is ignored', () => {
  const r = run(tree({ tauriExec: false }));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ELECTRON /m);
});

test('ROG_SHELL=tauri without a build fails with one clear line', () => {
  const r = run(tree({ tauri: false }), { ROG_SHELL: 'tauri' });
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stdout, '');
  const lines = r.stderr.trim().split('\n');
  assert.strictEqual(lines.length, 1, r.stderr);
  assert.match(lines[0], /ROG_SHELL=tauri/);
  assert.match(lines[0], /cargo build --release/);
});

test('ROG_SHELL=tauri with a build runs Tauri', () => {
  const r = run(tree(), { ROG_SHELL: 'tauri' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^TAURI --minimized$/m);
});

function staleTree(what) {
  const t = tree();
  const bin = path.join(t.desk, 'src-tauri', 'target', 'release', 'rog-monitor');
  const old = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(bin, old, old);
  if (what === 'renderer') {
    fs.mkdirSync(path.join(t.desk, 'renderer'));
    fs.writeFileSync(path.join(t.desk, 'renderer', 'app.js'), '// newer than the build\n');
  } else if (what.startsWith('src-tauri/')) {
    const file = path.join(t.desk, what);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '// newer than the build\n');
  } else {
    fs.writeFileSync(path.join(t.root, 'VERSION'), '24.0.0\n');
  }
  return t;
}

test('a Tauri build older than renderer/ falls back to Electron with a rebuild hint', () => {
  const t = staleTree('renderer');
  const r = run(t);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ELECTRON /m);
  assert.doesNotMatch(r.stdout, /TAURI/);
  assert.match(r.stderr, /older than this checkout/);
  assert.match(r.stderr, /cargo build --release/);
});

test('a Tauri build older than VERSION falls back to Electron', () => {
  const r = run(staleTree('version'));
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ELECTRON /m);
});

test('ROG_SHELL=tauri still runs an outdated build', () => {
  const r = run(staleTree('renderer'), { ROG_SHELL: 'tauri' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^TAURI --minimized$/m);
  assert.strictEqual(r.stderr, '');
});

test('a Tauri build newer than the checkout is used', () => {
  const t = tree();
  fs.mkdirSync(path.join(t.desk, 'renderer'));
  const old = new Date(Date.now() - 3600 * 1000);
  fs.writeFileSync(path.join(t.desk, 'renderer', 'app.js'), '//\n');
  fs.utimesSync(path.join(t.desk, 'renderer', 'app.js'), old, old);
  fs.utimesSync(path.join(t.desk, 'renderer'), old, old);
  const r = run(t);
  assert.match(r.stdout, /^TAURI --minimized$/m);
});

for (const file of ['src-tauri/src/fans.rs', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/tauri.conf.json']) {
  test(`a Tauri build older than ${file} falls back to Electron with a rebuild hint`, () => {
    const r = run(staleTree(file));
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /^ELECTRON /m);
    assert.doesNotMatch(r.stdout, /TAURI/);
    assert.match(r.stderr, /older than this checkout/);
    assert.match(r.stderr, /cargo build --release/);
  });
}

test('ROG_SHELL=tauri still runs a build older than src-tauri/', () => {
  const r = run(staleTree('src-tauri/src/main.rs'), { ROG_SHELL: 'tauri' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^TAURI --minimized$/m);
  assert.strictEqual(r.stderr, '');
});

test('build outputs in src-tauri/target/ and src-tauri/gen/ do not make the build stale', () => {
  const t = tree();
  const tauri = path.join(t.desk, 'src-tauri');
  const old = new Date(Date.now() - 3600 * 1000);
  for (const f of ['src/main.rs', 'Cargo.toml', 'Cargo.lock']) {
    fs.mkdirSync(path.dirname(path.join(tauri, f)), { recursive: true });
    fs.writeFileSync(path.join(tauri, f), '//\n');
    fs.utimesSync(path.join(tauri, f), old, old);
  }
  fs.utimesSync(path.join(tauri, 'src'), old, old);
  const bin = path.join(tauri, 'target', 'release', 'rog-monitor');
  const mid = new Date(Date.now() - 1800 * 1000);
  fs.utimesSync(bin, mid, mid);
  // Written by later builds (incremental caches, debug builds, generated capability schemas).
  fs.mkdirSync(path.join(tauri, 'target', 'debug'), { recursive: true });
  fs.writeFileSync(path.join(tauri, 'target', 'debug', 'rog-monitor'), 'x');
  fs.mkdirSync(path.join(tauri, 'gen', 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(tauri, 'gen', 'schemas', 'acl-manifests.json'), '{}');
  const r = run(t);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /^TAURI --minimized$/m);
  assert.strictEqual(r.stderr, '');
});
