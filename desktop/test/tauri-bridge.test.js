// El puente Tauri (renderer/tauri-bridge.js) debe exponer EXACTAMENTE la API de preload.js
// y mandar cada llamada al mismo canal IPC con los mismos argumentos.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'tauri-bridge.js'), 'utf8');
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
  vm.runInNewContext(SRC, ctx);
  return { win, calls, listeners, store };
}

// Pares (método, canal, args) leídos de preload.js.
function preloadMap() {
  const out = {};
  for (const m of PRELOAD.matchAll(/^ {2}(\w+): \(([^)]*)\) => ipcRenderer\.(?:invoke|send)\('([\w-]+)'(?:, (.+))?\),?$/gm)) {
    out[m[1]] = { params: m[2], channel: m[3], args: m[4] || '' };
  }
  return out;
}

test('expone todas las claves de preload.js y nada más', () => {
  const { win } = load();
  const want = [...PRELOAD.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]).sort();
  assert.deepStrictEqual([...Object.keys(win.rog)].sort(), want);
});

test('cada método va al mismo canal con los mismos argumentos', async () => {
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
    // reconstruye lo que preload enviaría con esos mismos valores
    const expected = spec.args
      ? JSON.parse(JSON.stringify(vm.runInNewContext(`[${spec.args}]`, Object.fromEntries(params.map((p, i) => [p, values[i]])))))
      : [];
    assert.deepStrictEqual(calls[0].args, expected, name);
  }
});

test('suscripciones: payload, sin payload y baja', async () => {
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

test('zoom: limita -3..4, null reinicia y guarda en localStorage', () => {
  const { win, calls, store } = load({ zoom: 3.5 });
  assert.deepStrictEqual(calls.at(-1), { cmd: 'rog_call', channel: 'zoom', args: [3.5] });
  win.rog.zoom(1);
  assert.strictEqual(store.zoomLevel, '4');
  win.rog.zoom(null);
  assert.strictEqual(store.zoomLevel, '0');
  win.rog.zoom(-9);
  assert.strictEqual(store.zoomLevel, '-3');
});

test('en Electron (window.rog ya existe) o sin Tauri no hace nada', () => {
  const existing = { mine: true };
  assert.strictEqual(load({ existing }).win.rog, existing);
  assert.strictEqual(load({ withTauri: false }).win.rog, undefined);
});
