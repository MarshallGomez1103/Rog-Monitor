// Bridge for the Tauri shell: defines window.rog with the SAME API as preload.js (Electron),
// so the renderer does not change. In Electron window.rog already exists (contextBridge) and this does nothing.
(function () {
  'use strict';
  const T = window.__TAURI__;
  if (window.rog || !T || !T.core) return;

  const call = (channel, ...args) => T.core.invoke('rog_call', { channel, args });
  const me = T.webviewWindow.getCurrentWebviewWindow();

  // Subscription to an event aimed at THIS window; returns the unsubscribe (like preload.js).
  const subscribe = (channel, withPayload = true) => (callback) => {
    let off = null;
    let gone = false;
    me.listen(channel, (e) => (withPayload ? callback(e.payload) : callback()))
      .then((un) => { if (gone) un(); else off = un; })
      .catch(() => {});
    return () => { gone = true; if (off) off(); };
  };

  let zoomLevel = parseFloat((() => { try { return localStorage.getItem('zoomLevel'); } catch (_) { return null; } })() || '0') || 0;
  const setZoom = (level) => {
    zoomLevel = level;
    call('zoom', level).catch(() => {});
    try { localStorage.setItem('zoomLevel', String(level)); } catch (_) {}
  };

  const api = {
    onStats: subscribe('stats'),
    onOverlayConfig: subscribe('overlay-config'),
    onBackendDown: subscribe('backend-down'),
    onBackendReconnecting: subscribe('backend-reconnecting', false),
    onMusicStopped: subscribe('music-stopped', false),
    onMusicStatus: subscribe('music-status'),
    onMusicExternal: subscribe('music-external'),
    onMusicLevels: subscribe('music-levels'),
    onCloseRequest: subscribe('close-request', false),
    onOverlayState: subscribe('overlay-state'),
    onDiskUsageProgress: subscribe('disk-usage-progress'),
    onDiskUsageDone: subscribe('disk-usage-done'),
    onFleetUpdate: subscribe('fleet-update'),
    onFleetState: subscribe('fleet-state'),
    fleetCommand: (cmd, alias) => call('fleet-command', { cmd, alias }),
    fleetAdd: (data) => call('fleet-add', data),
    diskUsageStart: (p) => call('disk-usage-start', { path: p }),
    diskUsageTrash: (p) => call('disk-usage-trash', { path: p }),
    diskUsageReveal: (p) => call('disk-usage-reveal', { path: p }),
    diskUsageCheck: (paths) => call('disk-usage-check', { paths }),
    overlayFit: (size) => { call('overlay-fit', size).catch(() => {}); },
    gameSessionCompare: (a, b) => call('game-session-compare', { a, b }),
    gameSessionNote: (id, text) => call('game-session-note', { id, text }),
    zoom: (delta) => setZoom(delta === null ? 0 : Math.max(-3, Math.min(4, zoomLevel + delta))),
    zoomTo: (level) => setZoom(level),
  };

  // The rest are invoke(channel, ...args) 1:1.
  const plain = {
    getGpuApis: 'get-gpu-apis', closeChoice: 'close-choice', setProfile: 'set-profile',
    setGpuMode: 'set-gpu-mode', checkUpdate: 'check-update', doUpdate: 'do-update',
    appInfo: 'app-info', appQuit: 'app-quit', getAutostart: 'get-autostart',
    setAutostart: 'set-autostart', setFanConfigMulti: 'set-fan-config-multi',
    getGamingCap: 'get-gaming-cap', setGamingCap: 'set-gaming-cap', reinstallApp: 'reinstall-app',
    uninstallApp: 'uninstall-app', killProcess: 'kill-process', listAllProcs: 'list-all-procs', listServices: 'list-services', memoryUsers: 'memory-users',
    setRecording: 'set-recording', exportEvents: 'export-events', getFanConfig: 'get-fan-config',
    setFanConfig: 'set-fan-config', fanBenchmark: 'fan-benchmark', reportIssue: 'report-issue',
    recordError: 'record-error', getErrorLog: 'get-error-log', diskHealth: 'disk-health',
    getSettings: 'get-settings', saveSettings: 'save-settings', getAuraState: 'get-aura-state',
    enableAuraService: 'enable-aura-service', applyAura: 'apply-aura',
    saveAuraProfile: 'save-aura-profile', deleteAuraProfile: 'delete-aura-profile',
    setAuraStartup: 'set-aura-startup', setMusicMode: 'set-music-mode',
    setMusicOptions: 'set-music-options',
    cpuBenchmark: 'cpu-benchmark', gpuBenchmark: 'gpu-benchmark', exportBenchmark: 'export-benchmark',
    gameSessionStart: 'game-session-start', gameSessionSample: 'game-session-sample',
    gameSessionStop: 'game-session-stop', gameSessionList: 'game-session-list',
    gameSessionGet: 'game-session-get', gameSessionBaseline: 'game-session-baseline',
    gameSessionDelete: 'game-session-delete', listDisplays: 'list-displays', setOverlay: 'set-overlay',
    getFpsLogging: 'get-fps-logging', setFpsLogging: 'set-fps-logging', getGameMode: 'get-game-mode',
    setGameMode: 'set-game-mode', setOverlayCompat: 'set-overlay-compat', relaunchApp: 'relaunch-app',
    exportConfig: 'export-config', importConfig: 'import-config', getPowerControl: 'get-power-control',
    getDeviceDocs: 'get-device-docs', openExternal: 'open-external', setPowerControl: 'set-power-control',
    resetPowerControl: 'reset-power-control', getThermalGuardian: 'get-thermal-guardian',
    setThermalGuardian: 'set-thermal-guardian', setBatteryLimit: 'set-battery-limit',
    getAmdGpu: 'get-amdgpu', setAmdGpu: 'set-amdgpu', readSmart: 'readSmart',
    getDrivers: 'get-drivers', historyQuery: 'history-query', historyExport: 'history-export',
    diskUsagePickFolder: 'disk-usage-pick-folder', diskUsageCancel: 'disk-usage-cancel',
    fleetStart: 'fleet-start', fleetStop: 'fleet-stop',
    getIncidents: 'incidents-list', getIncidentLog: 'incidents-log', collectIncident: 'incidents-collect',
    previewIncidentExport: 'incidents-preview', exportIncident: 'incidents-export',
  };
  for (const [name, channel] of Object.entries(plain)) api[name] = (...args) => call(channel, ...args);

  Object.defineProperty(window, 'rog', { value: Object.freeze(api), writable: false, configurable: false });
  if (zoomLevel) setZoom(zoomLevel);
})();
