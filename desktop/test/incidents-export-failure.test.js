'use strict';
// A run of the incident reader that fails carries its whole command line, --out included: the page
// gets a code and no folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const MAIN_PATH = path.resolve(__dirname, '..', 'main.js');

test('a failed export returns a code without the chosen folder', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-export-'));
  const filePath = path.join(home, 'picked.zip');
  const env = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  const prev = { execFile: cp.execFile, spawn: cp.spawn, spawnSync: cp.spawnSync, load: Module._load };
  const handlers = {};
  cp.execFile = (cmd, args, opts, cb) => process.nextTick(() => cb(new Error(`Command failed: ${cmd} ${args.join(' ')}`), '', ''));
  cp.spawn = () => { throw new Error('unexpected spawn'); };
  cp.spawnSync = () => ({ status: 1, stdout: '', stderr: '' });
  t.after(() => {
    Object.assign(cp, { execFile: prev.execFile, spawn: prev.spawn, spawnSync: prev.spawnSync });
    delete require.cache[MAIN_PATH];
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  const electron = {
    app: {
      isPackaged: false, setName() {}, setDesktopName() {}, getLocale: () => 'en-US', getPath: () => home,
      requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}), on() {}, quit() {}, exit() {}, relaunch() {},
    },
    BrowserWindow: class {},
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; }, on() {} },
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath }) },
    shell: {},
    screen: { on() {} },
    Tray: class {},
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
    nativeImage: { createFromPath: () => ({}) },
  };
  Module._load = function (request) {
    if (request === 'electron') return electron;
    return prev.load.apply(this, arguments);
  };
  try {
    delete require.cache[MAIN_PATH];
    require(MAIN_PATH);
  } finally {
    Module._load = prev.load;
  }
  assert.deepEqual(await handlers['incidents-export']({}, 'crash-1'), { ok: false, code: 'failed' });
});
