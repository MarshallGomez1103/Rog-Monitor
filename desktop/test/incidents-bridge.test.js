'use strict';
// The incidents of the Events page, from the page to rog_monitor.incidents, in both shells.
//
// Interface these tests rely on:
//  - window.rog.getIncidents(), getIncidentLog(id), collectIncident(), previewIncidentExport(id) and
//    exportIncident(id), in preload.js and in renderer/tauri-bridge.js, each on its own channel, the same
//    channel and arguments in both.
//  - Each handler runs `python -m rog_monitor.incidents` with: `list`, `log --id ID`, `collect`,
//    `preview --id ID`, `export --id ID --out PATH`, and returns its JSON reply.
//  - Export asks where to save first (dialog.showSaveDialog). Closing that dialog returns
//    {ok: false, code: "cancelled"} and runs no export; the reply never carries a folder.
//  - src-tauri/src/commands.rs has one arm per channel that runs the same command.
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

const ID = 'incident-1';
const CALLS = [
  { name: 'getIncidents', args: [], argv: ['list'] },
  { name: 'getIncidentLog', args: [ID], argv: ['log', '--id', ID] },
  { name: 'collectIncident', args: [], argv: ['collect'] },
  { name: 'previewIncidentExport', args: [ID], argv: ['preview', '--id', ID] },
  { name: 'exportIncident', args: [ID], argv: ['export', '--id', ID] },
];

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

function loadPreload() {
  const invokes = [];
  let api = null;
  withElectron({
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer: { invoke: (...call) => { invokes.push(call); return Promise.resolve({ ok: true }); }, send() {}, on() {}, removeListener() {} },
    webFrame: { getZoomLevel: () => 0, setZoomLevel() {} },
  }, () => {
    delete require.cache[PRELOAD_PATH];
    require(PRELOAD_PATH);
    delete require.cache[PRELOAD_PATH];
  });
  return { api, invokes };
}

// The channel each method of the page uses, taken from preload.js.
async function channels() {
  const { api, invokes } = loadPreload();
  const out = {};
  for (const { name, args } of CALLS) {
    assert.equal(typeof api[name], 'function', `window.rog.${name} is missing`);
    await api[name](...args);
    const [channel, ...sent] = invokes.at(-1);
    assert.deepEqual(sent, args, `${name} does not pass its arguments on`);
    out[name] = channel;
  }
  assert.equal(new Set(Object.values(out)).size, CALLS.length, 'two methods share a channel');
  return out;
}

// main.js with a fake Electron, a fake execFile and a temporary HOME; the app never gets ready.
function loadMain(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-incidents-'));
  const env = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  const prev = { execFile: cp.execFile, spawn: cp.spawn, spawnSync: cp.spawnSync };
  const main = { home, handlers: {}, calls: [], stdout: '{"ok":true}', dialogs: 0, choice: { canceled: true } };
  cp.execFile = (cmd, args, opts, cb) => {
    main.calls.push({ cmd: path.basename(cmd), args: [...args] });
    process.nextTick(() => cb(null, main.stdout, ''));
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
    ipcMain: { handle: (channel, fn) => { main.handlers[channel] = fn; }, on() {} },
    dialog: { showSaveDialog: async () => { main.dialogs += 1; return main.choice; } },
    shell: {},
    screen: { on() {} },
    Tray: class {},
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
    nativeImage: { createFromPath: () => ({}) },
  }, () => {
    delete require.cache[MAIN_PATH];
    require(MAIN_PATH);
  });
  return main;
}

test('preload and the Tauri bridge offer the five incident calls on the same channels', async () => {
  const names = await channels();
  const calls = [];
  const window = {
    __TAURI__: {
      core: { invoke: (cmd, payload) => { calls.push(JSON.parse(JSON.stringify({ cmd, ...payload }))); return Promise.resolve({ ok: true }); } },
      webviewWindow: { getCurrentWebviewWindow: () => ({ listen: () => Promise.resolve(() => {}) }) },
    },
  };
  const localStorage = { getItem: () => null, setItem() {} };
  vm.runInNewContext(read('renderer', 'tauri-bridge.js'), { window, localStorage, Object, Math, Promise, parseFloat, String });
  for (const { name, args } of CALLS) {
    assert.equal(typeof window.rog[name], 'function', `window.rog.${name} is missing in the Tauri bridge`);
    await window.rog[name](...args);
    assert.deepEqual(calls.at(-1), { cmd: 'rog_call', channel: names[name], args });
  }
});

test('list, log, collect and preview run the reader and pass its reply on', async (t) => {
  const names = await channels();
  const main = loadMain(t);
  for (const { name, args, argv } of CALLS.filter((c) => c.name !== 'exportIncident')) {
    main.stdout = JSON.stringify({ ok: true, from: name });
    assert.deepEqual(await main.handlers[names[name]]({}, ...args), { ok: true, from: name });
    const call = main.calls.at(-1);
    assert.match(call.cmd, /^python/);
    assert.deepEqual(call.args, ['-m', 'rog_monitor.incidents', ...argv]);
  }
});

test('export asks where to save, and a closed dialog writes nothing', async (t) => {
  const names = await channels();
  const main = loadMain(t);
  const exportOf = () => main.handlers[names.exportIncident]({}, ID);
  const exports = () => main.calls.filter((c) => c.args.includes('export'));

  const cancelled = await exportOf();
  assert.deepEqual([cancelled.ok, cancelled.code], [false, 'cancelled']);
  assert.equal(main.dialogs, 1);
  assert.equal(exports().length, 0);

  const filePath = path.join(main.home, 'picked.zip');
  main.choice = { canceled: false, filePath };
  main.stdout = JSON.stringify({ ok: true, path_name: 'picked.zip' });
  const saved = await exportOf();
  assert.deepEqual([saved.ok, saved.path_name], [true, 'picked.zip']);
  assert.ok(!JSON.stringify(saved).includes(main.home), 'the reply carries a folder');
  assert.deepEqual(exports().map((c) => c.args), [['-m', 'rog_monitor.incidents', 'export', '--id', ID, '--out', filePath]]);
});

// Rust is not built here: this reads the source of the arms.
test('Tauri core: each incident channel runs the same command, and export asks where to save', async () => {
  const names = await channels();
  const source = read('src-tauri', 'src', 'commands.rs');
  for (const { name, argv } of CALLS) {
    const start = source.search(new RegExp(`"${names[name]}"[^=\\n]*=>`));
    assert.ok(start >= 0, `commands.rs has no arm for ${names[name]}`);
    const rest = source.slice(start);
    const end = rest.slice(1).search(/\n {8}(?:"|\/\/|_ )/);
    const arm = end < 0 ? rest : rest.slice(0, end + 1);
    assert.ok(arm.includes('"rog_monitor.incidents"'), `${names[name]} does not run rog_monitor.incidents`);
    assert.ok(arm.includes(`"${argv[0]}"`), `${names[name]} does not run "${argv[0]}"`);
    if (name === 'exportIncident') {
      assert.ok(arm.includes('save_dialog'), 'export does not ask where to save');
      assert.ok(arm.includes('"cancelled"') && arm.includes('"--out"'), 'export ignores a closed dialog or the chosen file');
    }
  }
});
