'use strict';
// Behavioral tests for core classic renderer scripts using dom-shim.js:
// app.js, dashboard.js, cores.js, power.js, battery.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeEl, createEnv } = require('./helpers/dom-shim.js');

function flush(n = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(() => {});
  return p;
}

function makeRichEnv(opts = {}) {
  const env = createEnv(opts);
  const { window: win, document: doc } = env;
  // Stub globals missing from dom-shim.js.
  win.scrollX = 0;
  win.scrollY = 0;
  win.fetch = opts.fetch || (() => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }));
  win.structuredClone = (x) => JSON.parse(JSON.stringify(x));
  win.AbortController = class { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; } };
  win.URLSearchParams = URLSearchParams;
  win.CSS = { escape: (s) => String(s) };
  win.DOMParser = class { parseFromString() { return doc; } };
  win.Float32Array = Float32Array;
  win.Uint8Array = Uint8Array;
  win.open = () => {};
  win.console = { ...console, error() {}, warn() {}, log() {} };
  doc.createRange = () => ({ createContextualFragment: () => doc.createDocumentFragment() });
  doc.hidden = false;
  // Wire minimal querySelector/querySelectorAll helpers when tests supply selectors.
  env.qMap = new Map();
  env.qaMap = new Map();
  env.missingIds = new Set();
  const origGetById = doc.getElementById.bind(doc);
  doc.getElementById = (id) => (env.missingIds.has(id) ? null : origGetById(id));
  const origAppend = doc.body.appendChild.bind(doc.body);
  doc.body.appendChild = (c) => {
    if (c && c.id && env.missingIds.has(c.id)) {
      env.missingIds.delete(c.id);
      const stub = origGetById(c.id);
      // Point future getElementById(c.id) directly at the real created node.
      const prev = doc.getElementById;
      doc.getElementById = (id) => (id === c.id ? c : prev(id));
      void stub;
    }
    return origAppend(c);
  };
  const origQS = doc.querySelector.bind(doc);
  doc.querySelector = (sel) => (env.qMap.has(sel) ? env.qMap.get(sel) : origQS(sel));
  doc.querySelectorAll = (sel) => (env.qaMap.has(sel) ? env.qaMap.get(sel) : []);
  return env;
}

function realisticStats(overrides = {}) {
  return {
    ts: Date.now() / 1000,
    rapl_available: true,
    cpu_watts: 38.5,
    asus_profile: 'balanced',
    cpu: {
      model: 'Intel Core i9-14900HX',
      avg: 64.2,
      min: 48,
      max: 82,
      package: 68,
      usage: 34.5,
      hot90: 0,
      freq_ghz: 4.12,
      throttle_count: 1,
      epp: 'balance_performance',
      core_grid: [
        { cpu: 0, core_id: 0, usage: 52, ghz: 4.5, temp: 72 },
        { cpu: 1, core_id: 0, usage: 28, ghz: 4.3, temp: 68 },
        { cpu: 2, core_id: 4, usage: 15, ghz: 3.1, temp: 55 },
        { cpu: 3, core_id: 5, usage: 91, ghz: 3.8, temp: 92 },
      ],
    },
    gpu: {
      mode: 'Hybrid',
      active: { name: 'NVIDIA GeForce RTX 4080 Laptop GPU', temp: 61, util: 42, power: 55.2, mem_used: 3200, mem_total: 12288, clock_mhz: 2100 },
      gpus: [{ name: 'NVIDIA RTX 4080', temp: 61, util: 42, power: 55.2 }],
    },
    fans: [{ name: 'cpu_fan', rpm: 3200, max_rpm: 6200 }, { name: 'gpu_fan', rpm: 3100, max_rpm: 6100 }],
    fan_profile: 'balanced',
    sys: {
      ram_used_mb: 12288, ram_total_mb: 32768, swap_used_mb: 512, swap_total_mb: 8192,
      uptime_s: 7540, load: [1.2, 0.9, 0.7], net_rx_kbps: 120, net_tx_kbps: 45,
      disks: [{ block_dev: '/dev/nvme0n1', label: 'NVMe', mount: '/', used_gb: 120, total_gb: 500, percent: 24, temp: 38 }],
    },
    battery: {
      capacity: 82, status: 'Discharging', on_ac: true, watts: 0,
      health_percent: 88, cycle_count: 14, charge_limit: 80,
      energy_now_wh: 70, energy_full_wh: 79, energy_full_design_wh: 90,
    },
    events: [
      ['12:00:01', 'info', 'Started monitor', 'startup', {}],
      ['12:01:02', 'warn', 'CPU spike', 'temp', { temp: 91 }],
    ],
    procs: [
      { pid: 101, name: 'firefox', cpu: 22.4, cpu_core: 22.4, mem_mb: 1400, last_cpu: 0 },
      { pid: 202, name: 'node', cpu: 5.1, cpu_core: 5.1, mem_mb: 300, last_cpu: 3 },
    ],
    procs_by_core: {
      '0': [{ pid: 101, name: 'firefox', cpu: 22.4 }],
      '3': [{ pid: 202, name: 'node', cpu: 5.1 }, { pid: 303, name: 'gcc', cpu: 41.2 }],
    },
    limits: { cpu: [50, 75, 90], gpu: [50, 72, 85] },
    power_control: {
      controls: { pl1: { value: 65, unit: 'W' }, pl2: { value: 115, unit: 'W' } },
    },
    ...overrides,
  };
}

function makePowerState(overrides = {}) {
  return {
    ok: true,
    available: true,
    controls: {
      pl1: { value: 65, default: 65, min: 35, max: 115, unit: 'W', writable: true, label_en: 'PL1 Sustained' },
      pl2: { value: 115, default: 115, min: 45, max: 155, unit: 'W', writable: true, label_en: 'PL2 Burst' },
      dynamic_boost: { value: 20, default: 25, min: 5, max: 25, unit: 'W', writable: true, label_en: 'Dynamic Boost' },
      thermal_target: { value: 87, default: 87, min: 75, max: 87, unit: '°C', writable: false, reason_code: 'unsupported', label_en: 'Thermal Target' },
      base_clock_offset: { value: 0, default: 0, min: -100, max: 150, abs_min: -200, abs_max: 250, unit: 'MHz', writable: true, label_en: 'Core Offset' },
      mem_clock_offset: { value: 0, default: 0, min: -200, max: 400, unit: 'MHz', writable: false, reason_code: 'nvml_missing', label_en: 'Memory Offset' },
    },
    ...overrides,
  };
}

function attachFakeTree(el) {
  // Helper so querySelector('#id') / querySelector('.cls') inside dynamically built HTML work minimally.
  const cache = new Map();
  el.querySelector = (sel) => {
    if (!cache.has(sel)) {
      const child = new FakeEl('div', el.ownerDocument);
      child.id = sel.startsWith('#') ? sel.slice(1) : '';
      attachFakeTree(child);
      cache.set(sel, child);
    }
    return cache.get(sel);
  };
  el.querySelectorAll = (sel) => (el._qa && el._qa[sel]) || [];
  return el;
}

/* ==================== battery.js ==================== */
test('battery.js renders live stats, idle tooltip, health tiers, null state and applies charge limit', async () => {
  const toasts = [];
  let limitResp = { ok: true };
  const env = makeRichEnv({
    rogDefault: { ok: true },
    rog: {
      setBatteryLimit(v) {
        env.rogCalls.push(['setBatteryLimit', [v]]);
        return Promise.resolve(limitResp);
      },
    },
  });
  env.window.t = (k) => k;
  env.window.toast = (m, k) => toasts.push([m, k]);
  env.load('battery.js');

  assert.equal(typeof env.window.RogBattery.render, 'function');

  // Realistic plugged-in idle battery (0 W on AC, good health, cycles reported)
  env.window.RogBattery.render(realisticStats().battery);
  assert.equal(env.el('bat-charge').textContent, '82%');
  assert.equal(env.el('bat-status').textContent, 'battery.on_ac');
  assert.equal(env.el('bat-watts').textContent, '0 W');
  assert.equal(env.el('bat-watts').title, 'battery.watts_idle');
  assert.equal(env.el('bat-health').className, 'bat-health-good');
  assert.equal(env.el('bat-cycles').textContent, 14);
  assert.equal(env.el('bat-limit-value').value, '80');
  assert.equal(env.el('bat-cap-now').textContent, '70 Wh');
  assert.equal(env.el('bat-cap-design').textContent, '79 Wh / 90 Wh');
  assert.equal(env.el('bat-no-data').classList.contains('hidden'), true);

  // Warn/crit health tiers, discharging, 0 cycles unreported, missing energy values
  env.window.RogBattery.render({ capacity: 45, on_ac: false, watts: 18, health_percent: 65, cycle_count: 0 });
  assert.equal(env.el('bat-status').textContent, 'battery.on_bat');
  assert.equal(env.el('bat-health').className, 'bat-health-warn');
  assert.equal(env.el('bat-cycles').textContent, 'battery.na');
  assert.equal(env.el('bat-watts').attributes.title, undefined);
  assert.equal(env.el('bat-cap-now').textContent, 'battery.na');
  assert.equal(env.el('bat-cap-design').textContent, 'battery.na / battery.na');

  env.window.RogBattery.render({ capacity: 20, status: 'Low', health_percent: 42 });
  assert.equal(env.el('bat-health').className, 'bat-health-crit');
  assert.equal(env.el('bat-status').textContent, 'Low');

  // Limit apply button success & error
  env.el('bat-limit-value').value = '85';
  env.el('bat-limit-set').click();
  await flush();
  assert.deepEqual(env.rogCalls, [['setBatteryLimit', [85]]]);
  assert.equal(toasts.length, 0);

  limitResp = { ok: false, err: 'denied' };
  env.el('bat-limit-set').click();
  await flush();
  assert.deepEqual(toasts[0], ['denied', 'err']);

  // Fallback error message without err
  limitResp = { ok: false };
  env.el('bat-limit-set').click();
  await flush();
  assert.deepEqual(toasts[1], ['battery.limit_apply_error', 'err']);

  // Null / unavailable payload resets fields and shows no-data banner
  env.window.RogBattery.render(null);
  assert.equal(env.el('bat-no-data').classList.contains('hidden'), false);
  assert.equal(env.el('bat-charge').textContent, 'battery.na');
  assert.equal(env.el('bat-health').textContent, 'battery.na');
});

/* ==================== cores.js ==================== */
test('cores.js opens modal, patches hetero/flat core grids, opens detail modal and handles keys & lang', () => {
  const env = makeRichEnv();
  env.missingIds.add('cores-modal');
  env.missingIds.add('core-detail-modal');
  env.window.t = (k, vars) => (vars ? `${k}:${JSON.stringify(vars)}` : k);
  env.load('ui-utils.js', 'cpu-info.js', 'cores.js');

  assert.equal(typeof env.window.RogCores.open, 'function');
  const modal = env.document.body.children.find((c) => c.id === 'cores-modal');
  const detail = env.document.body.children.find((c) => c.id === 'core-detail-modal');
  assert.ok(modal && detail);

  // Open before data arrives -> shows empty state text
  env.window.RogCores.open();
  assert.equal(modal.classList.contains('hidden'), false);
  const gridEl = modal.querySelector('#cores-grid');
  // Parse data-cpu tiles on innerHTML assignment so in-place patching behaves like a real DOM.
  let rawGridHtml = '';
  const makeTile = (cpu) => {
    const tile = attachFakeTree(new FakeEl('div', env.document));
    tile.dataset.cpu = String(cpu);
    return tile;
  };
  Object.defineProperty(gridEl, 'innerHTML', {
    get: () => rawGridHtml,
    set: (v) => {
      rawGridHtml = String(v);
      const cpus = [...rawGridHtml.matchAll(/data-cpu="(\d+)"/g)].map((m) => Number(m[1]));
      gridEl.children = cpus.map(makeTile);
    },
  });
  env.window.RogCores.open();
  assert.match(gridEl.innerHTML, /Sin datos de núcleos todavía/);

  // Push realistic hetero stats (P-cores core_id=0 x2 + E-cores core_id=4,5)
  const OrigCoresDate = env.window.Date;
  let fakeNow = 10_000;
  env.window.Date = class extends OrigCoresDate { static now() { return fakeNow; } };
  env.pushStats(realisticStats());
  assert.match(gridEl.innerHTML, /badge-p/);
  assert.match(gridEl.innerHTML, /badge-e/);
  assert.match(modal.querySelector('#cores-sub').textContent, /i9-14900HX/);

  // Second tick patches tiles in place without rebuilding innerHTML
  fakeNow = 12_000;
  env.pushStats(realisticStats());
  assert.equal(gridEl.children[0].querySelector('.core-temp').textContent, '72°');
  assert.equal(gridEl.children[3].classList.contains('c-crit'), true);
  assert.equal(gridEl.children[2].classList.contains('c-cold'), true);
  assert.equal(gridEl.children[0].querySelector('.core-usage').textContent, '52%');
  assert.equal(gridEl.children[0].querySelector('.core-ghz b').textContent, '4.50');

  // Switch refresh interval button (delegated click)
  const rb = modal.querySelector('#cores-refresh-btns');
  rb.dispatchEvent({ type: 'click', target: { closest: () => ({ dataset: { ms: '2000' } }) } });

  // Open detail modal via Enter key on tile 3 (uses procs_by_core)
  const tile3 = { dataset: { cpu: '3' } };
  gridEl.dispatchEvent({ type: 'keydown', key: 'Enter', target: { closest: () => tile3 } });
  assert.equal(detail.classList.contains('hidden'), false);
  assert.match(detail.querySelector('#core-detail-procs').innerHTML, /gcc/);
  assert.match(detail.querySelector('#core-detail-title').textContent, /cores\.detail\.title:\{"cpu":3\}/);

  // Escape closes detail first, leaving grid modal open
  env.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(detail.classList.contains('hidden'), true);
  assert.equal(modal.classList.contains('hidden'), false);

  // Switch to homogeneous CPU (flat mode, no P/E badges) and click tile
  const flatStats = realisticStats();
  flatStats.cpu.core_grid = [
    { cpu: 0, core_id: 0, usage: 10, ghz: null, temp: null },
    { cpu: 1, core_id: 1, usage: 80, ghz: 3.4, temp: 81 },
  ];
  flatStats.procs_by_core = null;
  // Also test fallback filtering from latestProcs when procs_by_core is absent in fresh env
  const env2 = makeRichEnv();
  env2.missingIds.add('cores-modal');
  env2.missingIds.add('core-detail-modal');
  env2.window.t = (k) => k;
  env2.load('ui-utils.js', 'cpu-info.js', 'cores.js');
  const m2 = env2.document.body.children.find((c) => c.id === 'cores-modal');
  const d2 = env2.document.body.children.find((c) => c.id === 'core-detail-modal');
  const g2 = m2.querySelector('#cores-grid');
  let g2Html = '';
  Object.defineProperty(g2, 'innerHTML', {
    get: () => g2Html,
    set: (v) => {
      g2Html = String(v);
      g2.children = [...g2Html.matchAll(/data-cpu="(\d+)"/g)].map((m) => {
        const tile = attachFakeTree(new FakeEl('div', env2.document));
        tile.dataset.cpu = m[1];
        return tile;
      });
    },
  });
  env2.window.RogCores.open();
  env2.pushStats(flatStats);
  assert.match(g2.innerHTML, /core-flat/);
  g2.dispatchEvent({ type: 'click', target: { closest: () => ({ dataset: { cpu: '0' } }) } });
  assert.match(d2.querySelector('#core-detail-procs').innerHTML, /firefox/);

  // Switch to Info tab and back via keyboard, then Escape closes modal
  const tabs = modal.querySelector('#cores-tabs');
  tabs.dispatchEvent({ type: 'click', target: { closest: () => ({ dataset: { cpuTab: 'info' } }) } });
  assert.equal(modal.querySelector('#cores-panel-info').classList.contains('hidden'), false);
  tabs.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', target: { closest: () => ({ dataset: { cpuTab: 'info' } }) } });
  assert.equal(modal.querySelector('#cores-panel-grid').classList.contains('hidden'), false);

  env.window.i18n.set('es');
  env.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(modal.classList.contains('hidden'), true);
});

/* ==================== dashboard.js ==================== */
test('dashboard.js initializes layout, edit mode, hide/show/reset, split management and drag-drop', async () => {
  const env = makeRichEnv({
    localStorage: {
      dashboardLayout: JSON.stringify({
        order: [
          { key: 'battery', col: 'left' },
          { key: 'cpu', col: 'left' },
          { key: 'events', col: 'right' },
          { key: 'procs', col: 'right' },
          { key: 'ghost', col: 'left' },
        ],
        hidden: ['aura', 'ghost'],
      }),
      dashboardEditMode: '1',
    },
  });
  const doc = env.document;
  const controls = new FakeEl('div', doc);
  const leftCol = new FakeEl('div', doc);
  leftCol.className = 'col-left';
  const rightCol = new FakeEl('div', doc);
  rightCol.className = 'col-right';
  const splitDiv = new FakeEl('div', doc);
  splitDiv.className = 'split';
  rightCol.appendChild(splitDiv);

  const keys = ['cpu', 'gpu', 'fans', 'aura', 'history', 'bench', 'system', 'battery', 'disks', 'events', 'procs'];
  const blocks = {};
  for (const k of keys) {
    const art = new FakeEl('article', doc);
    art.dataset.block = k;
    art.className = 'card';
    const h2 = new FakeEl('h2', doc);
    const numI = new FakeEl('i', doc);
    h2.appendChild(numI);
    const ctrlMap = { h2, '.dash-handle': null, 'h2 > i.dash-num': numI };
    art.querySelector = (s) => (s === 'h2' ? h2 : s === 'i' || s === 'h2 > i.dash-num' ? numI : ctrlMap[s] || null);
    h2.querySelector = (s) => (s === 'i' ? numI : null);
    const parent = ['cpu', 'gpu', 'fans', 'aura'].includes(k) ? leftCol : (['events', 'procs'].includes(k) ? splitDiv : rightCol);
    parent.appendChild(art);
    blocks[k] = art;
  }

  leftCol.querySelectorAll = () => leftCol.children.filter((c) => c.dataset?.block);
  rightCol.querySelectorAll = () => rightCol.children.filter((c) => c.dataset?.block);
  rightCol.querySelector = (s) => (s === '.split' ? splitDiv : null);
  env.qMap.set('.controls', controls);
  env.qMap.set('.col-left', leftCol);
  env.qMap.set('.col-right', rightCol);
  for (const k of keys) env.qMap.set(`[data-block="${k}"]`, blocks[k]);
  env.qaMap.set('[data-block]', Object.values(blocks));
  env.qaMap.set('.col-left, .col-right', [leftCol, rightCol]);

  const savedPrefs = [];
  env.window.rogPrefs = {
    ready: Promise.resolve(),
    get: () => ({}),
    save: (patch) => { savedPrefs.push(patch); return Promise.resolve(); },
  };
  env.window.t = (k) => k;
  const toasts = [];
  env.window.toast = (m) => toasts.push(m);

  env.missingIds.add('dashboard-modal');
  env.missingIds.add('dash-btn');
  env.load('dashboard.js');
  await flush();

  // colsResetV2 moves battery back to right, ghost removed, aura hidden (order preserved within list)
  assert.equal(doc.documentElement.dataset.editMode, 'on');
  assert.equal(env.localStorage.getItem('dashboardLayout.colsResetV2'), '1');
  assert.equal(blocks.aura.classList.contains('dash-hidden'), true);
  assert.equal(blocks.battery.querySelector('h2 > i.dash-num').textContent, '01');
  assert.equal(blocks.cpu.querySelector('h2 > i.dash-num').textContent, '02');
  assert.equal(blocks.aura.querySelector('h2 > i.dash-num').textContent, '');
  // Topbar button created inside .controls
  const dashBtn = controls.children[0];
  assert.equal(dashBtn.id, 'dash-btn');
  const dashModal = doc.body.children.find((c) => c.id === 'dashboard-modal');
  assert.ok(dashModal);

  // Open modal via topbar button
  dashBtn.click();
  assert.equal(dashModal.classList.contains('hidden'), false);

  // Drag cpu from leftCol onto rightCol (between/at end)
  const dt = { effectAllowed: '', dropEffect: '', data: {}, setData(k, v) { this.data[k] = v; }, setDragImage() {} };
  blocks.cpu.dispatchEvent({ type: 'dragstart', dataTransfer: dt });
  assert.equal(blocks.cpu.classList.contains('dash-dragging'), true);
  rightCol.dispatchEvent({ type: 'dragover', clientY: 999, dataTransfer: dt });
  assert.equal(rightCol.dataset.dropTarget, 'right');
  rightCol.dispatchEvent({ type: 'drop', clientY: 999, dataTransfer: dt });
  blocks.cpu.dispatchEvent({ type: 'dragend' });
  assert.equal(blocks.cpu.classList.contains('dash-dragging'), false);
  // Dragleave removes drop target
  rightCol.dispatchEvent({ type: 'dragleave', relatedTarget: null });
  assert.equal(rightCol.dataset.dropTarget, undefined);

  // Toggle edit mode off prevents dragging
  env.el('dash-edit-toggle').checked = false;
  env.el('dash-edit-toggle').dispatchEvent({ type: 'change', target: env.el('dash-edit-toggle') });
  assert.equal(doc.documentElement.dataset.editMode, 'off');

  // Reset dashboard clears hidden blocks and persists via timer
  env.el('dash-reset-btn').click();
  assert.equal(blocks.aura.classList.contains('dash-hidden'), false);
  assert.equal(toasts[0], 'Tablero restablecido');
  env.tick();
  assert.ok(savedPrefs.length > 0);

  // Language change hook runs cleanly
  env.window.i18n.set('fr');
  // Close modal via close button
  env.el('dash-config-close').click();
  assert.equal(dashModal.classList.contains('hidden'), true);
});

/* ==================== power.js ==================== */
test('power.js opens modal, edits sliders/offsets, toggles advanced docs, guardian, apply & reset', async () => {
  let confirmAns = true;
  let powerResp = makePowerState();
  let applyResp = { ok: true, controls: makePowerState().controls };
  let resetResp = { ok: true };
  let guardianResp = {
    ok: true, active: false, enabled: false, scriptExists: true,
    mode: 'protection', cpuCeiling: 92, gpuCeiling: 83, dry: true,
    lastDecision: { decision: 'hold', reason: 'ok', values: { cpu: 70, gpu: 60, pl2: 115, db: 20, sim: 1 } },
  };
  const docsPayload = {
    vendors: {
      ASUS: {
        components: {
          'GPU-laptop': {
            models: ['RTX 4080', 'Zephyrus G16'],
            safe_range_rules: 'Stay within OEM TDP.',
            official_docs: [{ title: 'ASUS Guide', url: 'https://example.com/asus' }],
            source: 'ASUS OEM',
          },
        },
      },
    },
  };
  const env = makeRichEnv({
    rogDefault: { ok: true },
    rog: {
      getPowerControl: () => Promise.resolve(powerResp),
      setPowerControl: (p) => { env.rogCalls.push(['setPowerControl', [p]]); return Promise.resolve(applyResp); },
      resetPowerControl: () => { env.rogCalls.push(['resetPowerControl', []]); return Promise.resolve(resetResp); },
      getThermalGuardian: () => Promise.resolve(guardianResp),
      setThermalGuardian: (p) => { env.rogCalls.push(['setThermalGuardian', [p]]); return Promise.resolve({ ok: true }); },
      getGamingCap: () => Promise.resolve({ rpm: 5800, maxRpm: 6200 }),
      setGamingCap: (v) => { env.rogCalls.push(['setGamingCap', [v]]); return Promise.resolve({ ok: true, rpm: v }); },
      getDeviceDocs: () => Promise.resolve(docsPayload),
      openExternal: (u) => env.rogCalls.push(['openExternal', [u]]),
    },
  });
  env.window.t = (k) => k;
  env.window.rogConfirm = async () => confirmAns;
  const toasts = [];
  env.window.toast = (m, k) => toasts.push([m, k]);
  const tabBtns = ['guardian', 'cpu', 'gpu'].map((tab) => {
    const b = new FakeEl('button', env.document);
    b.dataset.tab = tab;
    return b;
  });
  env.qaMap.set('#power-tabs button', tabBtns);

  env.load('ui-utils.js', 'capability-reasons.js', 'power.js');
  env.document.dispatchEvent({ type: 'DOMContentLoaded' });

  // Open modal via topbar button
  env.el('power-btn').click();
  await flush(12);
  assert.equal(env.el('power-modal').classList.contains('hidden'), false);
  assert.equal(env.el('power-cpu-panel').children.length, 1);
  assert.equal(env.el('power-gpu-panel').children.length, 1);

  // Live stats update path while modal is open
  const liveBadge = new FakeEl('span', env.document);
  env.qMap.set('[data-power-live="pl1"]', liveBadge);
  env.pushStats(realisticStats());
  assert.equal(liveBadge.textContent, 'power.current_value');

  // Switch to CPU tab and move PL1 above PL2 to trigger warning & danger strip
  tabBtns[1].click();
  assert.equal(env.el('power-cpu-panel').classList.contains('active'), true);
  const cpuWrap = env.el('power-cpu-panel').children[0];
  const pl1Block = cpuWrap.children.find((c) => c.dataset?.key === 'pl1');
  const pl1Slider = pl1Block.children[3].children[0].children[0];
  pl1Slider.value = '115';
  pl1Slider.dispatchEvent({ type: 'input' });
  const pl2Block = cpuWrap.children.find((c) => c.dataset?.key === 'pl2');
  const pl2Num = pl2Block.children[3].children[1];
  pl2Num.value = '80';
  pl2Num.dispatchEvent({ type: 'input' });
  pl2Num.dispatchEvent({ type: 'change' });
  assert.equal(env.el('power-pl-warn').classList.contains('visible'), true);
  assert.equal(env.el('power-danger-strip').classList.contains('hidden'), false);
  assert.equal(env.el('power-apply').disabled, false);

  // Apply changes (cancel first, then confirm success)
  confirmAns = false;
  env.el('power-apply').click();
  await flush(8);
  assert.equal(env.rogCalls.filter((c) => c[0] === 'setPowerControl').length, 0);

  confirmAns = true;
  env.el('power-apply').click();
  await flush(12);
  const setCall = env.rogCalls.find((c) => c[0] === 'setPowerControl');
  assert.ok(setCall);
  assert.deepEqual(JSON.parse(JSON.stringify(setCall[1][0])), { pl1: 115, pl2: 80 });

  // Offset control advanced checkbox consent flow (decline then accept)
  const gpuWrap = env.el('power-gpu-panel').children[0];
  const offBlock = gpuWrap.children.find((c) => c.dataset?.key === 'base_clock_offset');
  const advLabel = offBlock.children.find((c) => c.className === 'power-advanced-toggle');
  const advCheck = advLabel.children[0];
  confirmAns = false;
  advCheck.checked = true;
  advCheck.dispatchEvent({ type: 'change' });
  await flush();
  assert.equal(advCheck.checked, false);

  confirmAns = true;
  advCheck.checked = true;
  advCheck.dispatchEvent({ type: 'change' });
  await flush();
  assert.equal(advCheck.checked, true);

  // Toggle Advanced docs panel, search model, show supported, check ack
  env.el('power-advanced-btn').click();
  await flush(10);
  const advPanel = env.el('power-advanced-panel');
  assert.equal(advPanel.classList.contains('hidden'), false);
  const selRow = advPanel.children.find((c) => c.className === 'power-advanced-selrow');
  const vendorSel = selRow.children[0].children[1];
  const compSel = selRow.children[1].children[1];
  const modelInput = selRow.children[2].children[1];
  vendorSel.value = 'ASUS';
  vendorSel.dispatchEvent({ type: 'change' });
  compSel.value = 'GPU-laptop';
  compSel.dispatchEvent({ type: 'change' });
  modelInput.value = '4080';
  modelInput.dispatchEvent({ type: 'input' });
  const tools = advPanel.children.find((c) => c.className === 'power-advanced-tools');
  tools.children[0].click();
  // Close advanced panel
  env.el('power-advanced-btn').click();
  await flush();
  assert.equal(advPanel.classList.contains('hidden'), true);

  // Guardian section: switch to Gaming, edit gaming cap, toggle enable
  const guardianSec = env.el('power-thermal-guardian');
  const modeRow = guardianSec.children.find((c) => c.className.includes('power-guardian-mode'));
  const gamingBtn = modeRow.children[1].children[1];
  gamingBtn.click();
  const gcRow = guardianSec.children.find((c) => c.className.includes('power-guardian-gamingcap'));
  gcRow.children[1].value = '6000';
  gcRow.children[1].dispatchEvent({ type: 'change' });
  await flush();
  assert.deepEqual(env.rogCalls.find((c) => c[0] === 'setGamingCap'), ['setGamingCap', [6000]]);
  const toggleBtn = guardianSec.children.find((c) => c.className.includes('power-thermal-toggle'));
  toggleBtn.click();
  await flush(10);
  assert.ok(env.rogCalls.some((c) => c[0] === 'setThermalGuardian'));

  // Factory reset
  env.el('power-reset').click();
  await flush(12);
  assert.ok(env.rogCalls.some((c) => c[0] === 'resetPowerControl'));

  // Unavailable path + close modal
  powerResp = { ok: true, available: false };
  env.el('power-btn').click();
  await flush(8);
  assert.equal(env.el('power-unavail').style.display, 'block');
  env.el('power-cancel').click();
  assert.equal(env.el('power-modal').classList.contains('hidden'), true);
});

test('power.js reads the limits again after an apply, and a late answer neither breaks nor reopens the dialog', async () => {
  const held = [];
  const hold = () => new Promise((resolve) => { held.push(resolve); });
  let reads = 0;
  let pl1 = 80;
  let onRead = null;
  const state = () => { const s = makePowerState(); s.controls.pl1.value = pl1; return s; };
  const env = makeRichEnv({
    rogDefault: { ok: true },
    rog: {
      getPowerControl: () => { reads += 1; return onRead ? onRead() : Promise.resolve(state()); },
      setPowerControl: hold,
    },
  });
  env.window.t = (k) => k;
  env.window.rogConfirm = async () => true;
  const toasts = [];
  env.window.toast = (m, k) => toasts.push([m, k]);
  env.load('ui-utils.js', 'capability-reasons.js', 'power.js');
  env.document.dispatchEvent({ type: 'DOMContentLoaded' });
  const modal = env.el('power-modal');
  const cpu = () => env.el('power-cpu-panel').children[0].children.find((c) => c.dataset?.key === 'pl1');
  async function openAndApply() {
    env.el('power-btn').click();
    await flush(12);
    const slider = cpu().children[3].children[0].children[0];
    slider.value = '70';
    slider.dispatchEvent({ type: 'input' });
    env.el('power-apply').click();
    await flush(8);
    assert.equal(held.length, 1);
    return held.pop();
  }

  // Part of the changes reached the hardware: the dialog shows what is there now
  let answer = await openAndApply();
  pl1 = 75;
  answer({ ok: false, err: 'GPU clocks: dismissed' });
  await flush(12);
  assert.equal(Number(cpu().children[3].children[0].children[0].value), 75);
  assert.equal(env.el('power-apply').textContent, 'APLICAR');
  assert.deepEqual(toasts.pop(), ['power.apply_failed', 'err']);

  // Closed while the password was asked for: it stays closed
  pl1 = 80;
  answer = await openAndApply();
  env.el('power-cancel').click();
  const before = reads;
  answer({ ok: false, err: 'dismissed' });
  await flush(12);
  assert.equal(modal.classList.contains('hidden'), true);
  assert.equal(reads, before);
  assert.deepEqual(toasts.pop(), ['power.apply_failed', 'err']);

  // Closed and opened again: the answer arrives while the limits are still being read
  answer = await openAndApply();
  env.el('power-cancel').click();
  const reading = [];
  onRead = () => new Promise((resolve) => { reading.push(resolve); });
  env.el('power-btn').click();
  answer({ ...state(), ok: true });
  await flush(8);
  reading.forEach((resolve) => resolve(state()));
  await flush(12);
  assert.deepEqual(toasts.pop(), ['power.applied_ok', 'ok']);
  assert.equal(modal.classList.contains('hidden'), false);
});

/* ==================== app.js ==================== */
test('app.js loads cleanly, handles stats stream, stale tick, dialogs, backend down and events', async () => {
  const env = makeRichEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      saveSettings: (p) => { env.rogCalls.push(['saveSettings', [p]]); return Promise.resolve({ ok: true }); },
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
      onCloseRequest: (cb) => { env._closeCb = cb; },
      onBackendDown: (cb) => { env._downCb = cb; },
      onBackendReconnecting: (cb) => { env._reconCb = cb; },
      onMusicStatus: (cb) => { env._musicCb = cb; },
      onMusicStopped: (cb) => { env._musicStopCb = cb; },
      onMusicExternal: (cb) => { env._musicExtCb = cb; },
      closeChoice: (p) => { env.rogCalls.push(['closeChoice', [p]]); return Promise.resolve(); },
    },
  });
  // Load minimal classic prerequisites in index.html order before app.js
  env.load(
    'i18n.js', 'ui-utils.js', 'modal-focus.js', 'cpu-info.js', 'gpu-info.js',
    'drivers-info.js', 'capability-reasons.js', 'process-action-view.js',
    'battery.js', 'sysinfo-view.js', 'disk-depth.js', 'disks.js', 'disk-usage.js',
    'procs-table.js', 'paged-list.js', 'widget-status-view.js',
    'chart-editor-model.js', 'charts-catalog.js', 'fan-curve-model.js',
    'aura-zones-model.js', 'overlay-metrics.js', 'overlay-view.js', 'overlay-prefs.js',
    'v25-graph.js', 'v25-shell.js', 'v25-summary.js',
    'v25-page-cpu.js', 'v25-page-mem.js', 'v25-page-gpu.js', 'v25-page-disk.js', 'v25-page-net.js',
    'v25-credits.js', 'app.js'
  );
  await flush(10);

  assert.equal(typeof env.window.rogConfirm, 'function');
  assert.equal(typeof env.window.rogChoiceDialog, 'function');
  assert.equal(typeof env.window.rogPrefs.save, 'function');

  // Feed realistic stats payload -> updates CPU, GPU, battery, power source, procs, events
  env.pushStats(realisticStats());
  assert.equal(env.el('cpu-model').textContent, 'Intel Core i9-14900HX');
  assert.equal(env.el('cpu-temp').textContent, '64.2');
  assert.equal(env.el('cpu-temp').className, 't-normal');
  assert.equal(env.el('cpu-util').textContent, '35%');
  assert.equal(env.el('cpu-watts').textContent, '38.5');
  assert.equal(env.el('power-source').className, 'power-source ac');
  assert.match(env.el('procs-body').innerHTML, /firefox/);
  assert.match(env.el('events').innerHTML, /Started monitor/);
  assert.equal(env.el('bat-charge').textContent, '82%');

  // Feed null/unavailable stats -> degrades gracefully without throwing
  env.pushStats({ cpu: {}, gpu: {}, sys: {}, battery: null, events: [], procs: [], rapl_available: false });
  assert.equal(env.el('cpu-temp').textContent, '--');
  assert.equal(env.el('cpu-watts').textContent, '--');
  assert.equal(env.el('power-source').textContent, '—');
  assert.equal(env.el('bat-no-data').classList.contains('hidden'), false);

  // Stale tick marks body stale when lastStatsAt is old
  const OrigAppDate = env.window.Date;
  const staleNow = OrigAppDate.now() + 20_000;
  env.window.Date = class extends OrigAppDate { static now() { return staleNow; } };
  try {
    env.tick();
    assert.equal(env.document.body.classList.contains('stale'), true);
  } finally {
    env.window.Date = OrigAppDate;
  }

  // Choice/confirm dialog resolves on OK click and Escape
  const dlgP = env.window.rogConfirm('Proceed?', { title: 'Test' });
  assert.equal(env.el('confirm-modal').classList.contains('hidden'), false);
  env.el('confirm-ok').click();
  assert.equal(await dlgP, true);
  assert.equal(env.el('confirm-modal').classList.contains('hidden'), true);

  const escP = env.window.rogConfirm('Cancel?');
  env.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(await escP, false);

  // About modal open/close & backend down/reconnecting callbacks
  env.el('about-btn').click();
  assert.equal(env.el('about-modal').classList.contains('hidden'), false);
  assert.match(env.el('about-version').textContent, /1\.0\.0/);
  env.el('about-close').click();
  assert.equal(env.el('about-modal').classList.contains('hidden'), true);

  env._downCb();
  env._reconCb();
  env._musicCb({ beat: 0.5, running: true });
  env._musicExtCb({ active: false });
  env._musicStopCb();

  // Close-request IPC flow chooses tray via alt button
  const closeP = env._closeCb();
  env.el('confirm-alt').click();
  await closeP;
  assert.deepEqual(JSON.parse(JSON.stringify(env.rogCalls.find((c) => c[0] === 'closeChoice'))), ['closeChoice', [{ choice: 'tray', remember: false }]]);

  // History preset toggle button executes cleanly
  env.el('chart-swap_gb').parentElement = new FakeEl('div', env.document);
  env.el('hist-mode').click();
  // Window error listener records error cleanly
  env.window.dispatchEvent({ type: 'error', message: 'boom', filename: 'x.js', lineno: 1, colno: 2 });
  env.window.dispatchEvent({ type: 'unhandledrejection', reason: new Error('rej') });
});
