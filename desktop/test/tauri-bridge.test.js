// The Tauri bridge (renderer/tauri-bridge.js) must expose EXACTLY the preload.js API
// and send each call to the same IPC channel with the same arguments.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { pathToFileURL } = require('node:url');

const TAURI_BRIDGE_PATH = path.join(__dirname, '..', 'renderer', 'tauri-bridge.js');
const SRC = fs.readFileSync(TAURI_BRIDGE_PATH, 'utf8');
const PRELOAD = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');

function load({ withTauri = true, existing = undefined, zoom = null } = {}) {
  const calls = [];
  const listeners = {};
  const store = zoom === null ? {} : { zoomLevel: String(zoom) };
  const win = {};
  if (existing) win.rog = existing;
  if (withTauri) {
    win.__TAURI__ = {
      core: { invoke: (cmd, payload) => { calls.push(JSON.parse(JSON.stringify({ cmd, ...payload }))); return Promise.resolve({ ok: true }); } },
      webviewWindow: {
        getCurrentWebviewWindow: () => ({
          listen: (name, cb) => {
            listeners[name] = cb;
            return Promise.resolve(() => { delete listeners[name]; });
          },
        }),
      },
    };
  }
  const ctx = { window: win, localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } }, Object, Math, Promise, parseFloat, String };
  vm.runInNewContext(SRC, ctx, { filename: pathToFileURL(TAURI_BRIDGE_PATH).href });
  return { win, calls, listeners, store };
}

// (method, channel, args) pairs read from preload.js.
function preloadMap() {
  const out = {};
  for (const m of PRELOAD.matchAll(/^ {2}(\w+): \(([^)]*)\) => ipcRenderer\.(?:invoke|send)\('([\w-]+)'(?:, (.+))?\),?$/gm)) {
    out[m[1]] = { params: m[2], channel: m[3], args: m[4] || '' };
  }
  return out;
}

test('exposes every key of preload.js and nothing else', () => {
  const { win } = load();
  const want = [...PRELOAD.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]).sort();
  assert.deepStrictEqual([...Object.keys(win.rog)].sort(), want);
});

test('each method goes to the same channel with the same arguments', async () => {
  const map = preloadMap();
  assert.ok(Object.keys(map).length > 60);
  for (const [name, spec] of Object.entries(map)) {
    const { win, calls } = load();
    const params = spec.params.split(',').map((s) => s.trim()).filter(Boolean);
    const values = params.map((_, i) => `v${i}`);
    await win.rog[name](...values);
    assert.strictEqual(calls.length, 1, name);
    assert.strictEqual(calls[0].cmd, 'rog_call');
    assert.strictEqual(calls[0].channel, spec.channel, name);
    // rebuilds what preload would send with those same values
    const expected = spec.args
      ? JSON.parse(JSON.stringify(vm.runInNewContext(`[${spec.args}]`, Object.fromEntries(params.map((p, i) => [p, values[i]])))))
      : [];
    assert.deepStrictEqual(calls[0].args, expected, name);
  }
});

test('subscriptions: payload, no payload and unsubscribe', async () => {
  const { win, listeners } = load();
  const got = [];
  const off = win.rog.onStats((p) => got.push(p));
  win.rog.onBackendReconnecting((...a) => got.push(a.length));
  await Promise.resolve();
  listeners.stats({ payload: { cpu: 1 } });
  listeners['backend-reconnecting']({ payload: null });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(got)), [{ cpu: 1 }, 0]);
  off();
  await Promise.resolve();
  assert.strictEqual(listeners.stats, undefined);
});

test('zoom: limits to -3..4, null resets and saves in localStorage', () => {
  const { win, calls, store } = load({ zoom: 3.5 });
  assert.deepStrictEqual(calls.at(-1), { cmd: 'rog_call', channel: 'zoom', args: [3.5] });
  win.rog.zoom(1);
  assert.strictEqual(store.zoomLevel, '4');
  win.rog.zoom(null);
  assert.strictEqual(store.zoomLevel, '0');
  win.rog.zoom(-9);
  assert.strictEqual(store.zoomLevel, '-3');
});

test('in Electron (window.rog already exists) or without Tauri it does nothing', () => {
  const existing = { mine: true };
  assert.strictEqual(load({ existing }).win.rog, existing);
  assert.strictEqual(load({ withTauri: false }).win.rog, undefined);
});
