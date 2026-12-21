'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const cp = require('node:child_process');

const MAIN_PATH = path.resolve(__dirname, '..', 'main.js');
const PRIV_PATH = path.resolve(__dirname, '..', 'priv.js');
const HELPER_CLIENT_PATH = path.resolve(__dirname, '..', 'helper-client.js');

function makeFakeWindow() {
  const win = new EventEmitter();
  win.destroyed = false;
  win.visible = false;
  win.minimized = false;
  win.bounds = null;
  win.loadedFile = null;
  win.webSent = [];
  win.throttling = null;
  win.isDestroyed = () => win.destroyed;
  win.isVisible = () => win.visible;
  win.isMinimized = () => win.minimized;
  win.show = () => { win.visible = true; win.minimized = false; win.emit('show'); };
  win.showInactive = () => { win.visible = true; };
  win.hide = () => { win.visible = false; win.emit('hide'); };
  win.minimize = () => { win.minimized = true; win.emit('minimize'); };
  win.restore = () => { win.minimized = false; win.emit('restore'); };
  win.focus = () => { win.emit('focus'); };
  win.close = () => {
    let prevented = false;
    win.emit('close', { preventDefault: () => { prevented = true; } });
    if (!prevented) {
      win.destroyed = true;
      win.emit('closed');
    }
  };
  win.loadFile = (f) => { win.loadedFile = f; };
  win.setBounds = (b) => { win.bounds = b; };
  win.setAlwaysOnTop = () => {};
  win.setVisibleOnAllWorkspaces = () => {};
  win.setIgnoreMouseEvents = () => {};
  win.webContents = {
    send: (ch, ...args) => { win.webSent.push([ch, ...args]); },
    setBackgroundThrottling: (v) => { win.throttling = v; },
  };
  return win;
}

function makeFakeChild() {
  const proc = new EventEmitter();
  proc.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  proc.stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  proc.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} });
  proc.pid = 4242;
  proc.killed = [];
  proc.kill = (sig) => { proc.killed.push(sig || 'SIGTERM'); return true; };
  return proc;
}

function setupMain(options = {}) {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-main-test-'));
  const prevHome = process.env.HOME;
  const prevXdg = process.env.XDG_CONFIG_HOME;
  const prevPath = process.env.PATH;
  const prevEnvFlags = {
    APPIMAGE: process.env.APPIMAGE,
    ROG_FLATPAK_HOST: process.env.ROG_FLATPAK_HOST,
    XDG_SESSION_TYPE: process.env.XDG_SESSION_TYPE,
    DISPLAY: process.env.DISPLAY,
  };
  process.env.HOME = tmpHome;
  process.env.XDG_CONFIG_HOME = path.join(tmpHome, '.config');
  delete process.env.ROG_FLATPAK_HOST;
  if (options.env) Object.assign(process.env, options.env);

  const docsDir = path.join(tmpHome, 'Documents');
  fs.mkdirSync(docsDir, { recursive: true });
  fs.mkdirSync(path.join(tmpHome, '.config', 'rog-monitor'), { recursive: true });

  const handlers = {};
  const ipcListeners = {};
  const appListeners = {};
  const screenListeners = {};
  const windows = [];
  const spawned = [];
  const execCalls = [];
  const externalUrls = [];
  let trayInstance = null;
  let trayMenuTemplate = null;
  let quitCalls = 0;
  let exitCalls = [];
  let relaunchCalls = [];
  let readyResolve;
  const readyPromise = new Promise((r) => { readyResolve = r; });

  const state = {
    execResponder: () => ({ err: null, stdout: '', stderr: '' }),
    spawnSyncResponder: () => ({ status: 0, stdout: '', stderr: '' }),
    saveDialogResult: { canceled: true, filePath: '' },
    openDialogResult: { canceled: true, filePaths: [] },
    messageBoxResult: { response: 1 },
    helperResult: { ok: true, path: '/usr/local/libexec/rog-monitor/rog-ctl.sh' },
    daemonAvailable: false,
    daemonResult: null,
    singleInstance: options.singleInstance !== false,
    trayThrows: !!options.trayThrows,
  };

  class FakeBrowserWindow {
    constructor(opts) {
      const w = makeFakeWindow();
      w.options = opts;
      windows.push(w);
      return w;
    }
  }

  class FakeTray {
    constructor(icon) {
      if (state.trayThrows) throw new Error('no tray');
      this.icon = icon;
      this.tooltip = '';
      this.menu = null;
      this.events = {};
      this.destroyed = false;
      trayInstance = this;
    }
    setToolTip(t) { this.tooltip = t; }
    setContextMenu(m) { this.menu = m; }
    on(ev, fn) { this.events[ev] = fn; }
    destroy() { this.destroyed = true; }
  }

  const fakeDisplay = { id: 1, label: 'Built-in', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 };
  const fakeElectron = {
    app: {
      isPackaged: false,
      setName: () => {},
      setDesktopName: () => {},
      getLocale: () => 'en-US',
      getPath: () => docsDir,
      requestSingleInstanceLock: () => state.singleInstance,
      whenReady: () => readyPromise,
      on: (ev, fn) => {
        if (!appListeners[ev]) appListeners[ev] = [];
        appListeners[ev].push(fn);
      },
      quit: () => { quitCalls++; },
      exit: (code) => { exitCalls.push(code); },
      relaunch: (opts) => { relaunchCalls.push(opts); },
    },
    BrowserWindow: FakeBrowserWindow,
    ipcMain: {
      handle: (ch, fn) => { handlers[ch] = fn; },
      on: (ch, fn) => { ipcListeners[ch] = fn; },
    },
    dialog: {
      showSaveDialog: async () => state.saveDialogResult,
      showOpenDialog: async () => state.openDialogResult,
      showMessageBox: async () => state.messageBoxResult,
    },
    shell: {
      openExternal: async (url) => { externalUrls.push(url); },
    },
    screen: {
      getPrimaryDisplay: () => fakeDisplay,
      getAllDisplays: () => [fakeDisplay],
      on: (ev, fn) => { screenListeners[ev] = fn; },
    },
    Tray: FakeTray,
    Menu: {
      buildFromTemplate: (tpl) => { trayMenuTemplate = tpl; return { items: tpl }; },
    },
    nativeImage: {
      createFromPath: () => ({
        isEmpty: () => false,
        resize: (sz) => ({ resized: sz, isEmpty: () => false }),
      }),
    },
  };

  const prevExecFile = cp.execFile;
  const prevSpawn = cp.spawn;
  const prevSpawnSync = cp.spawnSync;
  cp.execFile = (cmd, args, opts, cb) => {
    const entry = { cmd: path.basename(cmd), fullCmd: cmd, args: [...args], opts };
    execCalls.push(entry);
    const res = state.execResponder(cmd, args, opts) || { err: null, stdout: '', stderr: '' };
    const err = res.err || null;
    const stdout = res.stdout === undefined ? '' : res.stdout;
    const stderr = res.stderr === undefined ? '' : res.stderr;
    process.nextTick(() => cb(err, stdout, stderr));
  };
  cp.spawn = (cmd, args, opts) => {
    const child = makeFakeChild();
    spawned.push({ cmd, args: [...(args || [])], opts, child });
    return child;
  };
  cp.spawnSync = (cmd, args, opts) => state.spawnSyncResponder(cmd, args || [], opts);

  const priv = require(PRIV_PATH);
  const prevResolveHelper = priv.resolveHelper;
  priv.resolveHelper = (name) => (
    typeof state.helperResult === 'function' ? state.helperResult(name) : state.helperResult
  );

  const helperClient = require(HELPER_CLIENT_PATH);
  const prevAvailable = helperClient.available;
  const prevRequest = helperClient.request;
  helperClient.available = () => state.daemonAvailable;
  helperClient.request = async () => state.daemonResult;

  const prevLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return fakeElectron;
    return prevLoad.apply(this, arguments);
  };

  try {
    delete require.cache[MAIN_PATH];
    require(MAIN_PATH);
  } finally {
    Module._load = prevLoad;
  }

  return {
    tmpHome,
    docsDir,
    handlers,
    ipcListeners,
    appListeners,
    screenListeners,
    windows,
    spawned,
    execCalls,
    externalUrls,
    state,
    getTray: () => trayInstance,
    getTrayMenu: () => trayMenuTemplate,
    getQuitCalls: () => quitCalls,
    getExitCalls: () => exitCalls,
    getRelaunchCalls: () => relaunchCalls,
    fireReady: () => readyResolve(),
    cleanup() {
      // Stop background intervals cleanly via before-quit / window-all-closed
      for (const fn of appListeners['before-quit'] || []) fn();
      for (const fn of appListeners['window-all-closed'] || []) fn();
      cp.execFile = prevExecFile;
      cp.spawn = prevSpawn;
      cp.spawnSync = prevSpawnSync;
      priv.resolveHelper = prevResolveHelper;
      helperClient.available = prevAvailable;
      helperClient.request = prevRequest;
      delete require.cache[MAIN_PATH];
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
      if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = prevXdg;
      for (const [k, v] of Object.entries(prevEnvFlags)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmpHome, { recursive: true, force: true });
    },
  };
}

let ctx;
test.before(() => {
  ctx = setupMain();
});
test.after(() => {
  if (ctx) ctx.cleanup();
});

test('registers core IPC handlers and app lifecycle handles ready, tray, window, and second-instance', async () => {
  ctx.state.execResponder = (cmd, args) => {
    if (args.includes('apply-startup')) return { stdout: JSON.stringify({ ok: true, skipped: true }) };
    return { stdout: '' };
  };

  ctx.fireReady();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(ctx.windows.length, 1);
  const win = ctx.windows[0];
  assert.ok(win.loadedFile.endsWith(path.join('renderer', 'index.html')));
  win.emit('ready-to-show');
  assert.equal(win.visible, true);

  // Lifecycle visibility events
  win.emit('minimize');
  win.emit('restore');
  win.emit('hide');
  win.emit('show');
  win.emit('focus');

  // second-instance restores & focuses
  win.minimize();
  for (const fn of ctx.appListeners['second-instance']) fn();
  assert.equal(win.minimized, false);
  assert.equal(win.visible, true);

  // Tray exists and menu toggles window + overlay
  const tray = ctx.getTray();
  assert.ok(tray);
  assert.equal(tray.tooltip, 'ROG Monitor');
  tray.events.click();
  assert.equal(win.visible, false);
  tray.events.click();
  assert.equal(win.visible, true);

  const info = await ctx.handlers['app-info']({});
  assert.ok(info.appVersion);
  assert.ok(info.repo);
});

test('settings, profile, gpu mode, power control, thermal guardian, amdgpu, and battery limit IPC', async () => {
  // set-profile success (verified on first read) and failure
  ctx.state.execResponder = (cmd, args) => {
    if (path.basename(cmd) === 'busctl' && args.includes('set-property')) return { stdout: '' };
    if (path.basename(cmd) === 'busctl' && args.includes('get-property')) return { stdout: 's "performance"' };
    if (path.basename(cmd) === 'supergfxctl' && args.includes('-g')) return { stdout: 'Hybrid' };
    if (path.basename(cmd) === 'supergfxctl' && args.includes('-P')) return { stdout: 'No action pending' };
    if (path.basename(cmd) === 'supergfxctl' && args.includes('-p')) return { stdout: 'Nothing' };
    if (path.basename(cmd) === 'supergfxctl' && args.includes('--mode')) return { stdout: 'ok' };
    if (args.includes('rog_monitor.settings') && args.includes('get')) return { stdout: JSON.stringify({ ok: true, alerts: {} }) };
    if (args.includes('rog_monitor.settings') && args.includes('update')) return { stdout: JSON.stringify({ ok: true }) };
    if (args.includes('rog_monitor.power_control') && args.includes('state')) {
      return {
        stdout: JSON.stringify({
          ok: true,
          controls: {
            pl1: { writable: true, default: 45 },
            pl2: { writable: true, default: 80 },
          },
        }),
      };
    }
    if (args.includes('rog_monitor.power_control') && args.includes('apply')) {
      return { stdout: JSON.stringify({ ok: true, applied: ['pl1'], state: { available: true, controls: {} } }) };
    }
    if (args.includes('rog_monitor.amdgpu_ctl')) return { stdout: JSON.stringify({ ok: true, cards: [] }) };
    if (path.basename(cmd) === 'systemctl' && args[0] === 'is-active') return { stdout: 'active' };
    if (path.basename(cmd) === 'systemctl' && args[0] === 'is-enabled') return { stdout: 'enabled' };
    return { stdout: '' };
  };

  assert.deepEqual(await ctx.handlers['set-profile']({}, 'performance'), { ok: true, profile: 'performance', applied: true });
  assert.equal((await ctx.handlers['set-gpu-mode']({}, 'InvalidMode')).ok, false);
  const gpuRes = await ctx.handlers['set-gpu-mode']({}, 'Hybrid');
  assert.equal(gpuRes.ok, true);
  assert.equal(gpuRes.mode, 'Hybrid');

  // Settings
  assert.equal((await ctx.handlers['get-settings']({})).ok, true);
  assert.equal((await ctx.handlers['save-settings']({}, { lang: 'en' })).ok, true);

  // Battery limit
  assert.equal((await ctx.handlers['set-battery-limit']({}, 5)).ok, false);
  assert.equal((await ctx.handlers['set-battery-limit']({}, 80)).ok, true);

  // AMD GPU
  assert.equal((await ctx.handlers['get-amdgpu']({})).ok, true);
  assert.equal((await ctx.handlers['set-amdgpu']({}, null)).ok, false);
  assert.equal((await ctx.handlers['set-amdgpu']({}, { card: 'bad', action: 'bad' })).ok, false);
  assert.equal((await ctx.handlers['set-amdgpu']({}, { card: 'card0', action: 'perf-level', value: 'auto' })).ok, true);

  // Power control validation + apply + reset + docs + open-external
  assert.equal((await ctx.handlers['get-power-control']({})).ok, true);
  assert.equal((await ctx.handlers['set-power-control']({}, {})).ok, false);
  assert.equal((await ctx.handlers['set-power-control']({}, { pl1: '45' })).ok, false);
  const pcApply = await ctx.handlers['set-power-control']({}, { pl1: 45, base_clock_offset: 100 });
  assert.equal(pcApply.ok, true);
  assert.deepEqual(pcApply.applied, ['pl1']);

  ctx.state.helperResult = { ok: false, err: 'missing', needsInstall: true };
  assert.equal((await ctx.handlers['set-power-control']({}, { pl1: 45 })).ok, false);
  assert.equal((await ctx.handlers['set-power-control']({}, { base_clock_offset: 50 })).ok, false);
  ctx.state.helperResult = { ok: true, path: '/usr/local/libexec/rog-monitor/rog-ctl.sh' };

  const pcReset = await ctx.handlers['reset-power-control']({});
  assert.equal(pcReset.ok, true);

  const docs = await ctx.handlers['get-device-docs']({});
  assert.equal(docs.ok, true);
  assert.ok(Array.isArray(docs.docs));

  assert.equal((await ctx.handlers['open-external']({}, 'file:///etc/passwd')).ok, false);
  assert.equal((await ctx.handlers['open-external']({}, 'https://asus.com')).ok, true);
  assert.ok(ctx.externalUrls.includes('https://asus.com'));

  // Thermal guardian (including last_decision file)
  const tgPath = path.join(ctx.tmpHome, '.local', 'share', 'rog-monitor', 'thermal-guardian-state.json');
  fs.mkdirSync(path.dirname(tgPath), { recursive: true });
  fs.writeFileSync(tgPath, JSON.stringify({ updated: Date.now() / 1000, last_decision: { action: 'hold' } }));
  const tg = await ctx.handlers['get-thermal-guardian']({});
  assert.equal(tg.ok, true);
  assert.equal(tg.active, true);
  assert.equal(tg.enabled, true);
  assert.equal(tg.lastDecision.action, 'hold');

  const tgSet = await ctx.handlers['set-thermal-guardian']({}, { enabled: true, mode: 'gaming', cpuCeiling: 95, gpuCeiling: 85, dry: false });
  assert.equal(tgSet.ok, true);
  assert.equal(tgSet.mode, 'gaming');
  assert.equal(tgSet.cpuCeiling, 95);
  assert.equal(tgSet.gpuCeiling, 85);

  // Resident helper daemon branch in runPriv
  ctx.state.daemonAvailable = true;
  ctx.state.daemonResult = { ok: true, out: 'via-daemon', err: '' };
  assert.equal((await ctx.handlers['set-battery-limit']({}, 75)).out, 'via-daemon');
  ctx.state.daemonAvailable = false;
  ctx.state.daemonResult = null;
});

test('fan config, gaming cap, fan benchmark, smart, disk health, and disk usage IPC', async () => {
  const validCurves = {
    cpu: { temps: [40, 55, 65, 75, 82, 88, 92, 96], pwms: [30, 50, 80, 110, 140, 160, 200, 255] },
    gpu: { temps: [40, 55, 65, 75, 82, 88, 92, 96], pwms: [30, 50, 80, 110, 140, 160, 200, 255] },
  };

  // set-fan-config invalid & valid
  assert.equal((await ctx.handlers['set-fan-config']({}, { profile: 'balanced', curves: {} })).ok, false);
  ctx.state.execResponder = () => ({ stdout: 'ok' });
  assert.equal((await ctx.handlers['set-fan-config']({}, {
    profile: 'balanced',
    curves: validCurves,
    capByFan: { cpu: 4500, ignored: 3000 },
  })).ok, true);
  assert.equal((await ctx.handlers['set-fan-config']({}, {
    profile: 'quiet',
    curves: validCurves,
    cap: 4000,
  })).ok, true);

  // set-fan-config-multi
  assert.equal((await ctx.handlers['set-fan-config-multi']({}, { profiles: [] })).ok, false);
  assert.equal((await ctx.handlers['set-fan-config-multi']({}, {
    profiles: [{ profile: 'performance', curves: validCurves, capByFan: { gpu: 5000 } }],
  })).ok, true);

  // get-fan-config reads saved curves
  const fanGet = await ctx.handlers['get-fan-config']({}, 'balanced');
  assert.equal(fanGet.ok, true);
  assert.equal(fanGet.source, 'guardado');

  // get-fan-config fallback via scriptDefaults
  ctx.state.spawnSyncResponder = (cmd, args) => {
    if (cmd === 'bash' && args.includes('--defaults')) return { status: 0, stdout: JSON.stringify(validCurves) };
    if (cmd === 'which') return { status: 0, stdout: '/usr/bin/mangohud\n' };
    return { status: 0, stdout: '' };
  };
  const fanDef = await ctx.handlers['get-fan-config']({}, 'unknown-profile');
  assert.equal(fanDef.ok, true);

  // gaming cap
  assert.equal((await ctx.handlers['set-gaming-cap']({}, 4800)).rpm, 4800);
  assert.equal((await ctx.handlers['get-gaming-cap']({})).rpm, 4800);
  assert.equal((await ctx.handlers['set-gaming-cap']({}, 100)).rpm, null);

  // fan-benchmark
  ctx.state.execResponder = () => ({
    stdout: [
      'labels,cpu_fan,gpu_fan',
      'pwm,50,1500,1400',
      'pwm,128,3200,3000',
      'pwm,255,5400,5200',
    ].join('\n'),
  });
  const bench = await ctx.handlers['fan-benchmark']({});
  assert.equal(bench.ok, true);
  assert.equal(bench.max.cpu, 5400);

  ctx.state.execResponder = () => ({ stdout: 'no labels here' });
  assert.equal((await ctx.handlers['fan-benchmark']({})).ok, false);

  // disk-health
  ctx.state.execResponder = () => ({ stdout: '===/dev/nvme0n1\nPASSED\nTemp: 35 C\n' });
  const dh = await ctx.handlers['disk-health']({});
  assert.equal(dh.ok, true);
  assert.equal(dh.disks.length, 1);

  // readSmart: invalid device, needsInstall, empty output, bad JSON, good JSON
  assert.equal((await ctx.handlers['readSmart']({}, '/etc/passwd')).ok, false);
  ctx.state.helperResult = { ok: false, needsInstall: true, err: 'not installed' };
  assert.equal((await ctx.handlers['readSmart']({}, '/dev/nvme0n1')).reason, 'needs_install');
  ctx.state.helperResult = { ok: true, path: '/usr/local/libexec/rog-monitor/rog-ctl.sh' };
  ctx.state.execResponder = () => ({ stdout: '', stderr: 'cancelled', err: new Error('126') });
  assert.equal((await ctx.handlers['readSmart']({}, '/dev/nvme0n1')).ok, false);
  ctx.state.execResponder = () => ({ stdout: '{bad json' });
  assert.equal((await ctx.handlers['readSmart']({}, '/dev/nvme0n1')).reason, 'invalid');
  ctx.state.execResponder = () => ({
    stdout: JSON.stringify({
      smart_status: { passed: true },
      temperature: { current: 36 },
      nvme_smart_health_information_log: { percentage_used: 2, power_on_hours: 100 },
    }),
  });
  const smartOk = await ctx.handlers['readSmart']({}, '/dev/nvme0n1');
  assert.equal(smartOk.ok, true);
  assert.equal(smartOk.temperature.current, 36);

  // disk-usage
  ctx.state.openDialogResult = { canceled: true, filePaths: [] };
  assert.equal((await ctx.handlers['disk-usage-pick-folder']({})).cancelled, true);
  ctx.state.openDialogResult = { canceled: false, filePaths: [ctx.tmpHome] };
  assert.equal((await ctx.handlers['disk-usage-pick-folder']({})).path, ctx.tmpHome);
  assert.equal((await ctx.handlers['disk-usage-trash']({}, { path: '' })).reason, 'invalid_path');
  assert.equal((await ctx.handlers['disk-usage-trash']({}, { path: path.join(ctx.tmpHome, 'a') })).reason, 'no_scan');
  assert.equal((await ctx.handlers['disk-usage-reveal']({}, { path: '' })).reason, 'invalid_path');
  assert.equal((await ctx.handlers['disk-usage-reveal']({}, { path: path.join(ctx.tmpHome, 'a') })).reason, 'no_scan');
  await ctx.handlers['disk-usage-start']({}, { path: ctx.tmpHome });
  const scanProc = ctx.spawned[ctx.spawned.length - 1].child;
  scanProc.stdout.emit('data', JSON.stringify({ type: 'result', ok: true, root: ctx.tmpHome, tree: { name: 'root', children: [] } }) + '\n');
  scanProc.emit('close', 0);
  ctx.state.execResponder = () => ({ stdout: JSON.stringify({ ok: true }) });
  assert.equal((await ctx.handlers['disk-usage-trash']({}, { path: path.join(ctx.tmpHome, 'a') })).ok, true);
  assert.equal((await ctx.handlers['disk-usage-reveal']({}, { path: path.join(ctx.tmpHome, 'a') })).ok, true);
  assert.ok(ctx.handlers['disk-usage-cancel']({}));
});

test('fleet, aura, music mode, benchmarks, game sessions, history, and misc IPC', async () => {
  ctx.state.execResponder = (cmd, args) => {
    if (path.basename(cmd) === 'systemctl' && args[0] === 'is-active') return { stdout: 'active' };
    if (path.basename(cmd) === 'systemctl' && args[0] === 'is-enabled') return { stdout: 'enabled' };
    if (path.basename(cmd) === 'git' && args[0] === 'remote') return { stdout: 'git@github.com:org/rog-monitor.git\n' };
    if (args.includes('zones')) return { stdout: JSON.stringify({ supported: true, ids: [1, 2] }) };
    if (args.includes('rog_monitor.aura')) return { stdout: JSON.stringify({ ok: true, state: { effect: 'static' } }) };
    if (args.includes('rog_monitor.benchmarks')) return { stdout: JSON.stringify({ ok: true, score: 123 }) };
    if (args.includes('rog_monitor.game_session')) return { stdout: JSON.stringify({ ok: true }) };
    if (args.includes('rog_monitor.history_store')) return { stdout: JSON.stringify({ ok: true, rows: [] }) };
    if (args.includes('rog_monitor.gpu_info')) return { stdout: JSON.stringify({ ok: true, apis: [] }) };
    if (args.includes('rog_monitor.drivers')) return { stdout: JSON.stringify({ ok: true, drivers: [] }) };
    if (args.includes('--procs-all')) return { stdout: JSON.stringify({ ok: true, procs: [] }) };
    return { stdout: '' };
  };
  ctx.state.spawnSyncResponder = (cmd, args) => {
    if (cmd === 'pactl') return { status: 0, stdout: 'alsa_output.pci\n' };
    if (cmd === 'which' && args[0] === 'pw-record') return { status: 0, stdout: '/usr/bin/pw-record\n' };
    if (cmd === 'which' && args[0] === 'mangohud') return { status: 0, stdout: '/usr/bin/mangohud\n' };
    if (cmd === 'busctl' && args.includes('tree')) return { status: 0, stdout: '/xyz/ljones/aura/0001\n' };
    return { status: 1, stdout: '' };
  };

  // Fleet
  await ctx.handlers['fleet-start']({});
  await ctx.handlers['fleet-command']({}, { cmd: 'refresh', alias: 'srv1' });
  await ctx.handlers['fleet-stop']({});

  // One-shots & history
  assert.equal((await ctx.handlers['get-gpu-apis']({})).ok, true);
  assert.equal((await ctx.handlers['get-drivers']({})).ok, true);
  assert.equal((await ctx.handlers['list-all-procs']({})).ok, true);
  assert.equal((await ctx.handlers['history-query']({}, '7d')).ok, true);
  assert.equal((await ctx.handlers['history-query']({}, 'bad-range')).ok, true);
  ctx.state.saveDialogResult = { canceled: true, filePath: '' };
  assert.equal((await ctx.handlers['history-export']({}, '30d')).cancelled, true);
  ctx.state.saveDialogResult = { canceled: false, filePath: path.join(ctx.tmpHome, 'hist.csv') };
  assert.equal((await ctx.handlers['history-export']({}, '30d')).ok, true);

  // Aura
  assert.equal((await ctx.handlers['get-aura-state']({})).ok, true);
  assert.equal((await ctx.handlers['enable-aura-service']({})).ok, true);
  assert.equal((await ctx.handlers['apply-aura']({}, { effect: 'static' })).ok, true);
  assert.equal((await ctx.handlers['save-aura-profile']({}, { name: 'p1', state: {} })).ok, true);
  assert.equal((await ctx.handlers['delete-aura-profile']({}, 'p1')).ok, true);
  assert.equal((await ctx.handlers['set-aura-startup']({}, { name: 'p1', enabled: true })).ok, true);

  // Music mode start/data/exit/stop
  const musicOn = await ctx.handlers['set-music-mode']({}, {
    enabled: true,
    state: { brightness: 'med', colour: '#ff0000' },
    options: { zones: true, external: false },
  });
  assert.equal(musicOn.ok, true);
  assert.equal(musicOn.active, true);
  const musicChild = ctx.spawned[ctx.spawned.length - 1].child;
  musicChild.stdout.emit('data', Buffer.alloc(64));
  musicChild.emit('exit', 0);
  const musicOff = await ctx.handlers['set-music-mode']({}, { enabled: false });
  assert.equal(musicOff.ok, true);
  assert.equal(musicOff.active, false);

  // Benchmarks & recording
  assert.equal((await ctx.handlers['cpu-benchmark']({}, 10, { warmup: 1, reps: 1 })).ok, true);
  assert.equal((await ctx.handlers['gpu-benchmark']({}, 10, { warmup: 1, reps: 1 })).ok, true);
  assert.equal((await ctx.handlers['set-recording']({}, true)).ok, true);
  assert.equal(ctx.windows[0].throttling, false);

  // Game sessions
  assert.equal((await ctx.handlers['game-session-start']({})).ok, true);
  assert.equal((await ctx.handlers['game-session-sample']({}, 's1')).ok, true);
  assert.equal((await ctx.handlers['game-session-stop']({}, 's1')).ok, true);
  assert.equal((await ctx.handlers['game-session-list']({})).ok, true);
  assert.equal((await ctx.handlers['game-session-get']({}, 's1')).ok, true);
  assert.equal((await ctx.handlers['game-session-compare']({}, { a: 's1', b: 's2' })).ok, true);
  assert.equal((await ctx.handlers['game-session-baseline']({})).ok, true);
  assert.equal((await ctx.handlers['game-session-delete']({}, 's1')).ok, true);
  assert.equal((await ctx.handlers['game-session-note']({}, { id: 's1', text: 'note' })).ok, true);

  // Export benchmark & events
  const benchOut = path.join(ctx.tmpHome, 'bench.json');
  ctx.state.saveDialogResult = { canceled: false, filePath: benchOut };
  const expB = await ctx.handlers['export-benchmark']({}, { kind: 'cpu', text: '{}', csv: 'a,b\n1,2\n' });
  assert.equal(expB.ok, true);
  assert.ok(fs.existsSync(expB.csvPath));
  const evOut = path.join(ctx.tmpHome, 'events.txt');
  ctx.state.saveDialogResult = { canceled: false, filePath: evOut };
  assert.equal((await ctx.handlers['export-events']({}, 'event-line')).ok, true);

  // Error log & report-issue
  assert.equal((await ctx.handlers['record-error']({}, { message: 'boom' })).ok, true);
  assert.equal((await ctx.handlers['record-error']({}, 'plain')).ok, true);
  const errLog = await ctx.handlers['get-error-log']({});
  assert.equal(errLog.ok, true);
  assert.match(errLog.text, /boom/);
  const issue = await ctx.handlers['report-issue']({}, 'Bug body');
  assert.equal(issue.ok, true);
  assert.ok(ctx.externalUrls.some((u) => u.startsWith('https://github.com/org/rog-monitor/issues/new?')));

  // Export / import config
  const cfgBundle = path.join(ctx.tmpHome, 'cfg.json');
  ctx.state.saveDialogResult = { canceled: false, filePath: cfgBundle };
  assert.equal((await ctx.handlers['export-config']({})).ok, true);
  ctx.state.openDialogResult = { canceled: false, filePaths: [cfgBundle] };
  assert.equal((await ctx.handlers['import-config']({})).ok, true);

  const badBundle = path.join(ctx.tmpHome, 'bad.json');
  fs.writeFileSync(badBundle, '{"app":"other","configs":{}}');
  ctx.state.openDialogResult = { canceled: false, filePaths: [badBundle] };
  assert.equal((await ctx.handlers['import-config']({})).ok, false);

  // MangoHud FPS logging & game mode
  assert.equal((await ctx.handlers['set-fps-logging']({}, true)).ok, true);
  assert.equal((await ctx.handlers['get-fps-logging']({})).enabled, true);
  assert.equal((await ctx.handlers['set-game-mode']({}, true)).ok, true);
  assert.equal((await ctx.handlers['get-game-mode']({})).enabled, true);

  // Autostart
  assert.equal((await ctx.handlers['set-autostart']({}, true)).ok, true);
  assert.equal((await ctx.handlers['get-autostart']({})).enabled, true);
  assert.equal((await ctx.handlers['set-autostart']({}, false)).ok, true);
  assert.equal((await ctx.handlers['get-autostart']({})).enabled, false);
});

test('overlay, compat, close choice, check-update, reinstall, uninstall, and relaunch', async () => {
  const displays = await ctx.handlers['list-displays']({});
  assert.equal(displays.ok, true);
  assert.equal(displays.displays.length, 1);

  const setOv = await ctx.handlers['set-overlay']({}, { enabled: true, corner: 'top-left' });
  assert.equal(setOv.ok, true);
  assert.equal(ctx.windows.length, 2);
  const ov = ctx.windows[1];
  ov.emit('ready-to-show');
  assert.ok(ov.bounds);

  // overlay-fit ignores wrong sender, applies for overlay sender
  ctx.ipcListeners['overlay-fit']({ sender: ctx.windows[0].webContents }, { width: 300, height: 100 });
  ctx.ipcListeners['overlay-fit']({ sender: ov.webContents }, { width: 300, height: 100 });
  assert.ok(ov.bounds);

  // display events reposition overlay safely
  ctx.screenListeners['display-metrics-changed']();

  // Tray overlay toggle
  const overlayMenuItem = ctx.getTrayMenu().find((i) => /Overlay/.test(i.label || ''));
  overlayMenuItem.click();
  overlayMenuItem.click();

  // overlay compat
  assert.equal((await ctx.handlers['set-overlay-compat']({}, false)).ok, true);

  // close-choice & close event paths
  const mainWin = ctx.windows[0];
  await ctx.handlers['close-choice']({}, { choice: 'tray', remember: true });
  assert.equal(mainWin.visible, false);
  mainWin.close(); // prevented by tray action
  assert.equal(mainWin.destroyed, false);

  // check-update
  ctx.state.execResponder = () => ({ stdout: '' });
  await ctx.handlers['check-update']({});

  // reinstall-app (helper ok)
  ctx.state.helperResult = { ok: true, path: '/usr/local/libexec/rog-monitor/rog-ctl.sh' };
  ctx.state.execResponder = () => ({ stdout: 'ok' });
  assert.equal((await ctx.handlers['reinstall-app']({})).ok, true);

  // reinstall-app (helper missing -> user cancels dialog)
  ctx.state.helperResult = { ok: false, needsInstall: true, err: 'missing' };
  ctx.state.messageBoxResult = { response: 1 };
  assert.equal((await ctx.handlers['reinstall-app']({})).systemSkipped, true);

  // relaunch-app & app-quit
  const prevRelaunch = ctx.getRelaunchCalls().length;
  assert.equal((await ctx.handlers['relaunch-app']({})).ok, true);
  assert.equal(ctx.getRelaunchCalls().length, prevRelaunch + 1);

  assert.equal((await ctx.handlers['app-quit']({})).ok, true);
  assert.ok(ctx.getQuitCalls() >= 1);

  // uninstall-app (purge=true)
  ctx.state.helperResult = { ok: true, path: '/usr/local/libexec/rog-monitor/rog-ctl.sh' };
  const un = await ctx.handlers['uninstall-app']({}, { purge: true });
  assert.equal(un.ok, true);
});
