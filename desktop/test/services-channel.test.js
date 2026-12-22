'use strict';
// The read-only list of services and autostart applications, from the page to the reader.
//
// Interface these tests rely on:
//  - window.rog.listServices() takes no arguments and calls the channel "list-services",
//    in preload.js and in renderer/tauri-bridge.js.
//  - The handler runs `python -m rog_monitor.services --json` and returns its reply as is.
//  - Both shells give the reader more than 20 s: it may run four commands one after another,
//    each with its own 5 s limit, and a hung one must end as a partial reply, not a failed call.
//  - Nothing can start, stop, enable or disable a service.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const DESKTOP = path.resolve(__dirname, '..');
const MAIN_PATH = path.join(DESKTOP, 'main.js');
const PRELOAD_PATH = path.join(DESKTOP, 'preload.js');
const read = (...parts) => fs.readFileSync(path.join(DESKTOP, ...parts), 'utf8');

const REPLY = {
  ok: true,
  partial: [],
  services: [{ id: 'sshd.service', scope: 'system', description: 'OpenSSH server', active: 'active', sub: 'running', enabled: 'enabled' }],
  autostart: [{ id: 'example.desktop', name: 'Example', enabled: true, scope: 'user' }],
};

function withElectron(electron, load) {
  const prevLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return electron;
    return prevLoad.apply(this, arguments);
  };
  try {
    return load();
  } finally {
    Module._load = prevLoad;
  }
}

// main.js with a fake Electron, a fake execFile and a temporary HOME; the app never gets ready.
function loadMain(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-services-'));
  const env = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, PATH: process.env.PATH };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  const prev = { execFile: cp.execFile, spawn: cp.spawn, spawnSync: cp.spawnSync };
  const handlers = {};
  const calls = [];
  const state = { stdout: '' };
  cp.execFile = (cmd, args, opts, cb) => {
    calls.push({ cmd: path.basename(cmd), args: [...args], opts });
    process.nextTick(() => cb(null, state.stdout, ''));
  };
  cp.spawn = () => { throw new Error('unexpected spawn'); };
  cp.spawnSync = () => ({ status: 1, stdout: '', stderr: '' });
  t.after(() => {
    Object.assign(cp, prev);
    delete require.cache[MAIN_PATH];
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  withElectron({
    app: {
      isPackaged: false, setName() {}, setDesktopName() {}, getLocale: () => 'en-US', getPath: () => home,
      requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}), on() {}, quit() {}, exit() {}, relaunch() {},
    },
    BrowserWindow: class {},
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; }, on() {} },
    dialog: {},
    shell: {},
    screen: { on() {} },
    Tray: class {},
    Menu: { buildFromTemplate: (tpl) => tpl },
    nativeImage: {},
  }, () => {
    delete require.cache[MAIN_PATH];
    require(MAIN_PATH);
  });
  return { handlers, calls, state };
}

test('list-services runs the reader and passes its reply on', async (t) => {
  const { handlers, calls, state } = loadMain(t);
  assert.equal(typeof handlers['list-services'], 'function', 'no handler on the list-services channel');

  const replies = [
    REPLY,
    { ...REPLY, partial: ['user', 'autostart'], autostart: [] },
    { ok: false, code: 'services_unavailable', err: 'nothing could be read' },
  ];
  for (const reply of replies) {
    calls.length = 0;
    state.stdout = `${JSON.stringify(reply)}\n`;
    // Whatever the page sends, it never reaches the command line.
    const got = await handlers['list-services']({}, '--user', { unit: 'sshd.service' });
    assert.deepEqual(got, reply);
    assert.equal(calls.length, 1);
    assert.match(calls[0].cmd, /^python/);
    assert.deepEqual(calls[0].args, ['-m', 'rog_monitor.services', '--json']);
    assert.ok(calls[0].opts.timeout > 20000, `the reader is stopped after ${calls[0].opts.timeout} ms`);
  }
});

test('preload: listServices() calls list-services with no arguments', async () => {
  const invokes = [];
  let api = null;
  withElectron({
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer: { invoke: (...call) => { invokes.push(call); return Promise.resolve(REPLY); }, send() {}, on() {}, removeListener() {} },
    webFrame: { getZoomLevel: () => 0, setZoomLevel() {} },
  }, () => {
    delete require.cache[PRELOAD_PATH];
    require(PRELOAD_PATH);
    delete require.cache[PRELOAD_PATH];
  });
  assert.equal(typeof api.listServices, 'function', 'window.rog.listServices is missing');
  assert.deepEqual(await api.listServices(), REPLY);
  assert.deepEqual(invokes, [['list-services']]);
});

test('Tauri bridge: listServices() calls list-services with no arguments', async () => {
  const calls = [];
  const window = {
    __TAURI__: {
      core: { invoke: (cmd, payload) => { calls.push(JSON.parse(JSON.stringify({ cmd, ...payload }))); return Promise.resolve(REPLY); } },
      webviewWindow: { getCurrentWebviewWindow: () => ({ listen: () => Promise.resolve(() => {}) }) },
    },
  };
  const localStorage = { getItem: () => null, setItem() {} };
  vm.runInNewContext(read('renderer', 'tauri-bridge.js'), { window, localStorage, Object, Math, Promise, parseFloat, String });
  assert.equal(typeof window.rog.listServices, 'function', 'window.rog.listServices is missing');
  await window.rog.listServices();
  assert.deepEqual(calls, [{ cmd: 'rog_call', channel: 'list-services', args: [] }]);
});

// Rust is not built here: this reads the source of the one arm.
test('Tauri core: list-services runs the same reader with the same allowance', () => {
  const arm = read('src-tauri', 'src', 'commands.rs').match(
    /"list-services"\s*=>\s*\{?\s*run_json_module\(\s*ctx,\s*"rog_monitor\.services",\s*&sv\(&\["--json"\]\),\s*([\d_]+),?\s*\)\s*\.await/);
  assert.ok(arm, 'commands.rs has no list-services arm that runs rog_monitor.services --json');
  assert.ok(Number(arm[1].replace(/_/g, '')) > 20000, `the reader is stopped after ${arm[1]} ms`);
});

test('the page can list services and nothing more', () => {
  const keys = [...read('preload.js').matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  assert.deepEqual(keys.filter((k) => /service/i.test(k)).sort(), ['enableAuraService', 'listServices']);
});
