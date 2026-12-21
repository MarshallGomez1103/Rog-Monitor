'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const PRELOAD_PATH = path.resolve(__dirname, '..', 'preload.js');

function loadPreload(initialZoom = 0, storage = new Map()) {
  const invokes = [];
  const sends = [];
  const listeners = new Map();
  const removed = [];
  let exposedName = null;
  let exposedApi = null;
  let zoomLevel = initialZoom;
  const storageWrites = [];

  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        exposedName = name;
        exposedApi = api;
      },
    },
    ipcRenderer: {
      invoke(channel, ...args) {
        invokes.push([channel, ...args]);
        return Promise.resolve({ ok: true, channel, args });
      },
      send(channel, ...args) {
        sends.push([channel, ...args]);
      },
      on(channel, fn) {
        if (!listeners.has(channel)) listeners.set(channel, []);
        listeners.get(channel).push(fn);
      },
      removeListener(channel, fn) {
        removed.push([channel, fn]);
        const list = listeners.get(channel) || [];
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
    },
    webFrame: {
      getZoomLevel: () => zoomLevel,
      setZoomLevel: (lvl) => { zoomLevel = lvl; },
    },
  };

  const prevLocalStorage = global.localStorage;
  const prevLoad = Module._load;
  global.localStorage = {
    setItem(k, v) {
      if (storage instanceof Error) throw storage;
      storage.set(k, v);
      storageWrites.push([k, v]);
    },
  };
  Module._load = function (request) {
    if (request === 'electron') return fakeElectron;
    return prevLoad.apply(this, arguments);
  };

  try {
    delete require.cache[PRELOAD_PATH];
    require(PRELOAD_PATH);
  } finally {
    Module._load = prevLoad;
  }

  return {
    exposedName,
    api: exposedApi,
    invokes,
    sends,
    listeners,
    removed,
    storage,
    storageWrites,
    getZoom: () => zoomLevel,
    restore() {
      if (prevLocalStorage === undefined) delete global.localStorage;
      else global.localStorage = prevLocalStorage;
      delete require.cache[PRELOAD_PATH];
    },
  };
}

test('exposes window.rog with all invoke and send bridges', async () => {
  const env = loadPreload();
  try {
    assert.equal(env.exposedName, 'rog');
    assert.ok(env.api && typeof env.api === 'object');

    const invokeCases = [
      ['getGpuApis', [], 'get-gpu-apis', []],
      ['getDrivers', [], 'get-drivers', []],
      ['closeChoice', [{ choice: 'tray', remember: true }], 'close-choice', [{ choice: 'tray', remember: true }]],
      ['setProfile', ['performance'], 'set-profile', ['performance']],
      ['setGpuMode', ['Hybrid'], 'set-gpu-mode', ['Hybrid']],
      ['checkUpdate', [], 'check-update', []],
      ['doUpdate', [], 'do-update', []],
      ['appInfo', [], 'app-info', []],
      ['appQuit', [], 'app-quit', []],
      ['getAutostart', [], 'get-autostart', []],
      ['setAutostart', [true], 'set-autostart', [true]],
      ['setFanConfigMulti', [{ profiles: [] }], 'set-fan-config-multi', [{ profiles: [] }]],
      ['getGamingCap', [], 'get-gaming-cap', []],
      ['setGamingCap', [4500], 'set-gaming-cap', [4500]],
      ['reinstallApp', [], 'reinstall-app', []],
      ['uninstallApp', [{ purge: false }], 'uninstall-app', [{ purge: false }]],
      ['killProcess', [1234], 'kill-process', [1234]],
      ['listAllProcs', [], 'list-all-procs', []],
      ['setRecording', [true], 'set-recording', [true]],
      ['exportEvents', ['log'], 'export-events', ['log']],
      ['getFanConfig', ['balanced'], 'get-fan-config', ['balanced']],
      ['setFanConfig', [{ profile: 'balanced' }], 'set-fan-config', [{ profile: 'balanced' }]],
      ['fanBenchmark', [], 'fan-benchmark', []],
      ['reportIssue', ['desc'], 'report-issue', ['desc']],
      ['recordError', [{ message: 'err' }], 'record-error', [{ message: 'err' }]],
      ['getErrorLog', [], 'get-error-log', []],
      ['diskHealth', [], 'disk-health', []],
      ['getSettings', [], 'get-settings', []],
      ['historyQuery', ['7d'], 'history-query', ['7d']],
      ['historyExport', ['30d'], 'history-export', ['30d']],
      ['saveSettings', [{ lang: 'en' }], 'save-settings', [{ lang: 'en' }]],
      ['getAuraState', [], 'get-aura-state', []],
      ['enableAuraService', [], 'enable-aura-service', []],
      ['applyAura', [{ effect: 'static' }], 'apply-aura', [{ effect: 'static' }]],
      ['saveAuraProfile', [{ name: 'p1', state: {} }], 'save-aura-profile', [{ name: 'p1', state: {} }]],
      ['deleteAuraProfile', ['p1'], 'delete-aura-profile', ['p1']],
      ['setAuraStartup', [{ name: 'p1', enabled: true }], 'set-aura-startup', [{ name: 'p1', enabled: true }]],
      ['setMusicMode', [{ enabled: true }], 'set-music-mode', [{ enabled: true }]],
      ['cpuBenchmark', [30, { warmup: 2 }], 'cpu-benchmark', [30, { warmup: 2 }]],
      ['gpuBenchmark', [60, { reps: 2 }], 'gpu-benchmark', [60, { reps: 2 }]],
      ['exportBenchmark', [{ kind: 'cpu', text: '{}' }], 'export-benchmark', [{ kind: 'cpu', text: '{}' }]],
      ['gameSessionStart', [], 'game-session-start', []],
      ['gameSessionSample', ['s1'], 'game-session-sample', ['s1']],
      ['gameSessionStop', ['s1'], 'game-session-stop', ['s1']],
      ['gameSessionList', [], 'game-session-list', []],
      ['gameSessionGet', ['s1'], 'game-session-get', ['s1']],
      ['gameSessionCompare', ['s1', 's2'], 'game-session-compare', [{ a: 's1', b: 's2' }]],
      ['gameSessionBaseline', [], 'game-session-baseline', []],
      ['gameSessionDelete', ['s1'], 'game-session-delete', ['s1']],
      ['gameSessionNote', ['s1', 'hi'], 'game-session-note', [{ id: 's1', text: 'hi' }]],
      ['listDisplays', [], 'list-displays', []],
      ['setOverlay', [{ enabled: true }], 'set-overlay', [{ enabled: true }]],
      ['getFpsLogging', [], 'get-fps-logging', []],
      ['setFpsLogging', [true], 'set-fps-logging', [true]],
      ['getGameMode', [], 'get-game-mode', []],
      ['setGameMode', [false], 'set-game-mode', [false]],
      ['setOverlayCompat', [true], 'set-overlay-compat', [true]],
      ['relaunchApp', [], 'relaunch-app', []],
      ['exportConfig', [], 'export-config', []],
      ['importConfig', [], 'import-config', []],
      ['getPowerControl', [], 'get-power-control', []],
      ['getDeviceDocs', [], 'get-device-docs', []],
      ['openExternal', ['https://example.com'], 'open-external', ['https://example.com']],
      ['setPowerControl', [{ pl1: 45 }], 'set-power-control', [{ pl1: 45 }]],
      ['resetPowerControl', [], 'reset-power-control', []],
      ['getThermalGuardian', [], 'get-thermal-guardian', []],
      ['setThermalGuardian', [{ enabled: true }], 'set-thermal-guardian', [{ enabled: true }]],
      ['setBatteryLimit', [80], 'set-battery-limit', [80]],
      ['getAmdGpu', [], 'get-amdgpu', []],
      ['setAmdGpu', [{ card: 'card0', action: 'power_limit', value: 120 }], 'set-amdgpu', [{ card: 'card0', action: 'power_limit', value: 120 }]],
      ['readSmart', ['/dev/nvme0n1'], 'readSmart', ['/dev/nvme0n1']],
      ['diskUsagePickFolder', [], 'disk-usage-pick-folder', []],
      ['diskUsageStart', ['/data/sample'], 'disk-usage-start', [{ path: '/data/sample' }]],
      ['diskUsageCancel', [], 'disk-usage-cancel', []],
      ['diskUsageTrash', ['/data/sample/tmp'], 'disk-usage-trash', [{ path: '/data/sample/tmp' }]],
      ['diskUsageReveal', ['/data/sample/tmp'], 'disk-usage-reveal', [{ path: '/data/sample/tmp' }]],
      ['fleetStart', [], 'fleet-start', []],
      ['fleetStop', [], 'fleet-stop', []],
      ['fleetCommand', ['refresh', 'srv1'], 'fleet-command', [{ cmd: 'refresh', alias: 'srv1' }]],
    ];

    for (const [method, callArgs, channel, expectedArgs] of invokeCases) {
      env.invokes.length = 0;
      await env.api[method](...callArgs);
      assert.deepEqual(env.invokes, [[channel, ...expectedArgs]], `mismatch for ${method}`);
    }

    env.api.overlayFit({ width: 220, height: 90 });
    assert.deepEqual(env.sends, [['overlay-fit', { width: 220, height: 90 }]]);
  } finally {
    env.restore();
  }
});

test('on* subscriptions deliver payloads (or 0 args) and unsubscribe via removeListener', () => {
  const env = loadPreload();
  try {
    const withPayload = [
      ['onStats', 'stats'],
      ['onOverlayConfig', 'overlay-config'],
      ['onBackendDown', 'backend-down'],
      ['onMusicStatus', 'music-status'],
      ['onMusicExternal', 'music-external'],
      ['onOverlayState', 'overlay-state'],
      ['onDiskUsageProgress', 'disk-usage-progress'],
      ['onDiskUsageDone', 'disk-usage-done'],
      ['onFleetUpdate', 'fleet-update'],
      ['onFleetState', 'fleet-state'],
    ];
    for (const [method, channel] of withPayload) {
      const received = [];
      const unsub = env.api[method]((...args) => received.push(args));
      const [fn] = env.listeners.get(channel);
      fn({}, { ok: channel });
      assert.deepEqual(received, [[{ ok: channel }]], method);
      unsub();
      assert.equal(env.listeners.get(channel).length, 0, `${method} unsub`);
    }

    const noPayload = [
      ['onBackendReconnecting', 'backend-reconnecting'],
      ['onMusicStopped', 'music-stopped'],
      ['onCloseRequest', 'close-request'],
    ];
    for (const [method, channel] of noPayload) {
      const received = [];
      const unsub = env.api[method]((...args) => received.push(args));
      const [fn] = env.listeners.get(channel);
      fn({}, 'ignored');
      assert.deepEqual(received, [[]], `${method} must pass 0 args`);
      unsub();
      assert.equal(env.listeners.get(channel).length, 0, `${method} unsub`);
    }
    assert.equal(env.removed.length, withPayload.length + noPayload.length);
  } finally {
    env.restore();
  }
});

test('zoom and zoomTo clamp, reset on null, persist to localStorage, and ignore storage errors', () => {
  const env = loadPreload(1);
  try {
    env.api.zoom(0.5);
    assert.equal(env.getZoom(), 1.5);
    assert.equal(env.storage.get('zoomLevel'), '1.5');

    env.api.zoom(10);
    assert.equal(env.getZoom(), 4);
    assert.equal(env.storage.get('zoomLevel'), '4');

    env.api.zoom(-20);
    assert.equal(env.getZoom(), -3);
    assert.equal(env.storage.get('zoomLevel'), '-3');

    env.api.zoom(null);
    assert.equal(env.getZoom(), 0);
    assert.equal(env.storage.get('zoomLevel'), '0');

    env.api.zoomTo(2.25);
    assert.equal(env.getZoom(), 2.25);
    assert.equal(env.storage.get('zoomLevel'), '2.25');
  } finally {
    env.restore();
  }

  const failing = loadPreload(0, new Error('quota'));
  try {
    assert.doesNotThrow(() => failing.api.zoom(1));
    assert.equal(failing.getZoom(), 1);
    assert.doesNotThrow(() => failing.api.zoomTo(2));
    assert.equal(failing.getZoom(), 2);
  } finally {
    failing.restore();
  }
});
