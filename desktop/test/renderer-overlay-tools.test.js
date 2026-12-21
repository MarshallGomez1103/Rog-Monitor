'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, loadClassic, FakeEl } = require('./helpers/dom-shim');

const flush = () => new Promise((r) => setImmediate(r));
const clone = (v) => JSON.parse(JSON.stringify(v));

function matches(node, sel) {
  if (!node || !sel) return false;
  if (sel.startsWith('#')) return node.id === sel.slice(1);
  if (sel.startsWith('.')) return node.classList && node.classList.contains(sel.slice(1));
  return node.tagName === sel.toUpperCase();
}

function findAll(root, sel, out = []) {
  for (const c of root.children || []) {
    if (matches(c, sel)) out.push(c);
    findAll(c, sel, out);
  }
  return out;
}

function attachTreeQuery(el) {
  el.querySelector = (sel) => findAll(el, sel)[0] || null;
  el.querySelectorAll = (sel) => {
    const attrMatch = sel.match(/^\[data-([\w-]+)\]$/);
    if (attrMatch) {
      const prop = attrMatch[1].replace(/-(\w)/g, (_, c) => c.toUpperCase());
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (c.dataset && prop in c.dataset) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    }
    return findAll(el, sel);
  };
  return el;
}

/* ==================== chart-editor-ui.js ==================== */

function setupChartEditor(opts = {}) {
  const env = createEnv({ lang: 'en' });
  const win = env.window;
  const doc = env.document;
  const savedLists = [];
  let modalOpen = false;

  const box = env.el('hist-editor');
  const editBtn = env.el('hist-edit');
  box.classList.add('hidden');
  box.getBoundingClientRect = () => ({ left: 0, right: 200, top: 0, bottom: 200, width: 200, height: 200 });
  const inserted = [];
  box.insertAdjacentElement = (_pos, node) => { inserted.push(node); return node; };

  const makeRow = (key, top, bottom) => {
    const r = doc.createElement('div');
    r.className = 'hist-edit-row';
    r.dataset.key = key;
    r.getBoundingClientRect = () => ({ left: 0, right: 200, top, bottom, width: 200, height: bottom - top });
    r.setPointerCapture = () => { r._captured = true; };
    r.releasePointerCapture = () => { r._released = true; };
    return r;
  };
  const rows = [
    makeRow('cpu_temp', 0, 40),
    makeRow('cpu_power', 40, 80),
    makeRow('gpu_temp', 80, 120),
    makeRow('gpu_power', 120, 160),
  ];
  const focusBtn = doc.createElement('button');
  let focused = null;
  focusBtn.focus = () => { focused = 'focusBtn'; };
  editBtn.focus = () => { focused = 'editBtn'; };

  box.contains = (node) => node === focusBtn || rows.includes(node) || node === box;
  box.querySelector = (sel) => {
    const rowMatch = sel.match(/\.hist-edit-row\[data-key="([^"]+)"\]/);
    if (rowMatch) return rows.find((r) => r.dataset.key === rowMatch[1]) || null;
    if (sel.includes('[data-act="toggle"]') || sel.includes('input,button') || sel.includes('data-preset')) return focusBtn;
    return null;
  };
  box.querySelectorAll = (sel) => {
    if (sel.includes('.hist-edit-row[data-key]')) return rows;
    if (sel.includes('.dragging') || sel.includes('.drop-above')) {
      return rows.filter((r) => r.classList.contains('dragging') || r.classList.contains('drop-above') || r.classList.contains('drop-below'));
    }
    return [];
  };
  doc.querySelector = (sel) => (sel === '.modal:not(.hidden)' && modalOpen ? doc.createElement('div') : null);
  doc.activeElement = focusBtn;

  win.$ = (id) => doc.getElementById(id);
  win.t = (k, v) => (v ? `${k}:${JSON.stringify(v)}` : k);
  win.escapeHtml = (s) => String(s);
  win.histList = (opts.initialList || ['cpu_temp', 'cpu_power', 'gpu_temp', 'gpu_power']).slice();
  win.setHistCharts = (next) => {
    win.histList = next.slice();
    savedLists.push(win.histList.slice());
    if (win.RogChartEditorUI) win.RogChartEditorUI.sync();
  };

  loadClassic(env, 'charts-catalog.js');
  win.CHART_CATALOG = win.RogChartsCatalog.CHART_CATALOG;
  win.HIST_PRESETS = win.RogChartsCatalog.HIST_PRESETS;
  if (opts.withModel !== false) loadClassic(env, 'chart-editor-model.js');
  loadClassic(env, 'chart-editor-ui.js');

  return {
    env, win, doc, box, editBtn, rows, live: inserted[0], savedLists,
    setModalOpen: (v) => { modalOpen = v; },
    getFocused: () => focused,
  };
}

test('chart-editor-ui: exits cleanly when RogChartEditor model is missing', () => {
  const s = setupChartEditor({ withModel: false });
  assert.equal(s.win.RogChartEditorUI, undefined);
});

test('chart-editor-ui: open, render, preset, toggle, move up/down, last-active guard, close', () => {
  const s = setupChartEditor();
  // Open editor
  s.editBtn.click();
  assert.equal(s.box.classList.contains('hidden'), false);
  assert.equal(s.editBtn.getAttribute('aria-expanded'), 'true');
  assert.match(s.box.innerHTML, /cpu_temp/);
  assert.equal(s.getFocused(), 'focusBtn');

  // Switch preset
  const presetBtn = {
    dataset: { act: 'preset', preset: 'usage' },
    closest: (sel) => (sel === '[data-act]' ? presetBtn : null),
  };
  s.box.dispatchEvent({ type: 'click', target: presetBtn });
  assert.deepEqual(clone(s.win.histList), ['cpu_usage', 'ram_gb', 'swap_gb', 'gpu_util']);

  // Move up on first row (aria-disabled) -> ignored
  const disabledUp = {
    dataset: { act: 'up' },
    getAttribute: (k) => (k === 'aria-disabled' ? 'true' : null),
    closest: (sel) => (sel === '[data-act]' ? disabledUp : sel === '[data-key]' ? { dataset: { key: 'cpu_usage' } } : null),
  };
  const beforeCount = s.savedLists.length;
  s.box.dispatchEvent({ type: 'click', target: disabledUp });
  assert.equal(s.savedLists.length, beforeCount);

  // Move down on cpu_usage -> swaps with ram_gb and announces via live region
  const downBtn = {
    dataset: { act: 'down' },
    getAttribute: () => 'false',
    closest: (sel) => (sel === '[data-act]' ? downBtn : sel === '[data-key]' ? { dataset: { key: 'cpu_usage' } } : null),
  };
  s.box.dispatchEvent({ type: 'click', target: downBtn });
  assert.deepEqual(clone(s.win.histList.slice(0, 2)), ['ram_gb', 'cpu_usage']);
  assert.match(s.live.textContent, /chart\.moved_to/);

  // Toggle off until 1 left, then refuse removing the last active chart
  for (const key of ['cpu_usage', 'swap_gb', 'gpu_util']) {
    const chk = {
      dataset: { act: 'toggle' }, checked: false,
      closest: (sel) => (sel === '[data-act]' ? chk : sel === '[data-key]' ? { dataset: { key } } : null),
    };
    s.box.dispatchEvent({ type: 'click', target: chk });
  }
  assert.deepEqual(clone(s.win.histList), ['ram_gb']);
  const lastChk = {
    dataset: { act: 'toggle' }, checked: false,
    closest: (sel) => (sel === '[data-act]' ? lastChk : sel === '[data-key]' ? { dataset: { key: 'ram_gb' } } : null),
  };
  s.box.dispatchEvent({ type: 'click', target: lastChk });
  assert.deepEqual(clone(s.win.histList), ['ram_gb']);
  assert.equal(lastChk.checked, true);

  // Language change rerenders while open
  const prevHtml = s.box.innerHTML;
  s.win.i18n.set('es');
  assert.equal(typeof s.box.innerHTML, 'string');
  assert.ok(prevHtml.length > 0);

  // Close editor via button
  s.editBtn.click();
  assert.equal(s.box.classList.contains('hidden'), true);
  assert.equal(s.editBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(s.getFocused(), 'editBtn');
});

test('chart-editor-ui: Alt+Arrow reorder, pointer drag drop/cancel, swallow click, and Escape rules', () => {
  const s = setupChartEditor();
  s.editBtn.click();

  // Alt+ArrowUp moves cpu_power above cpu_temp
  const rowTarget = {
    closest: (sel) => (sel.includes('.hist-edit-row[data-key]') ? s.rows[1] : null),
  };
  s.box.dispatchEvent({ type: 'keydown', altKey: true, key: 'ArrowUp', target: rowTarget });
  assert.deepEqual(clone(s.win.histList.slice(0, 2)), ['cpu_power', 'cpu_temp']);

  // Reset list via preset temp
  const dragTarget = (row, grip = false) => ({
    closest: (sel) => {
      if (sel.includes('.hist-edit-row[data-key]')) return row;
      if (sel === 'button, input') return null;
      if (sel === '.hist-edit-grip') return grip ? {} : null;
      return null;
    },
  });

  // Pointer down (non-mouse outside grip ignored)
  s.box.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerType: 'touch', clientX: 10, clientY: 10, target: dragTarget(s.rows[0], false) });
  // Mouse drag cpu_temp (index 1, after Alt+ArrowUp) down onto gpu_temp (index 2, y=100)
  s.box.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerType: 'mouse', clientX: 10, clientY: 10, target: dragTarget(s.rows[0]) });
  s.box.dispatchEvent({ type: 'pointermove', isPrimary: true, pointerId: 1, clientX: 10, clientY: 100 });
  assert.equal(s.rows[0].classList.contains('dragging'), true);
  assert.equal(s.rows[2].classList.contains('drop-below'), true);
  s.box.dispatchEvent({ type: 'selectstart' });
  s.box.dispatchEvent({ type: 'pointerup', isPrimary: true, pointerId: 1, clientX: 10, clientY: 100 });
  assert.deepEqual(clone(s.win.histList.slice(0, 3)), ['cpu_power', 'gpu_temp', 'cpu_temp']);
  assert.equal(s.rows[0]._released, true);

  // Follow-up click after drag is swallowed
  let prevented = false;
  s.box.dispatchEvent({ type: 'click', target: s.rows[0], preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true);
  s.env.tick();

  // Drag + Escape cancels drag without closing editor
  s.box.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerType: 'mouse', clientX: 10, clientY: 10, target: dragTarget(s.rows[0]) });
  s.box.dispatchEvent({ type: 'pointermove', isPrimary: true, pointerId: 2, clientX: 10, clientY: 60 });
  s.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: s.rows[0] });
  assert.equal(s.box.classList.contains('hidden'), false);
  assert.equal(s.rows[0].classList.contains('dragging'), false);

  // Pointercancel / lostpointercapture clean up drag
  s.box.dispatchEvent({ type: 'pointerdown', button: 0, isPrimary: true, pointerType: 'mouse', clientX: 10, clientY: 10, target: dragTarget(s.rows[0]) });
  s.box.dispatchEvent({ type: 'pointermove', isPrimary: true, pointerId: 3, clientX: 10, clientY: 60 });
  s.box.dispatchEvent({ type: 'lostpointercapture' });
  assert.equal(s.rows[0].classList.contains('dragging'), false);

  // Escape ignored when another modal is open; closes editor otherwise
  s.setModalOpen(true);
  s.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: s.editBtn });
  assert.equal(s.box.classList.contains('hidden'), false);
  s.setModalOpen(false);
  s.doc.dispatchEvent({ type: 'keydown', key: 'Escape', target: s.editBtn });
  assert.equal(s.box.classList.contains('hidden'), true);
});

/* ==================== commands.js ==================== */
// Note: commands.js implements the privileged pkexec commands transparency modal
// (openCommands / closeCommands / RogCommands); it has no search/filter palette.

function setupCommands(opts = {}) {
  const env = createEnv({ lang: opts.lang || 'en' });
  const doc = env.document;
  const win = env.window;
  const registered = [];
  let applied = 0;

  win.i18n.register = (d) => registered.push(d);
  win.i18n.apply = () => { applied += 1; };
  if (opts.withT) win.t = (k) => (k === 'common.close' ? 'Close' : `T:${k}`);

  // Intercept getElementById so commands-modal / commands-close are only returned after creation.
  const realEls = new Map();
  const origGet = doc.getElementById.bind(doc);
  doc.getElementById = (id) => {
    if (id === 'commands-modal' || id === 'commands-close') return realEls.get(id) || null;
    return origGet(id);
  };

  function makeCard(html) {
    const card = new FakeEl('div', doc);
    card.className = 'modal-card wide';
    card.innerHTML = html;
    card.replaceWith = (next) => {
      const parent = card.parentNode;
      if (!parent) return;
      const i = parent.children.indexOf(card);
      if (i >= 0) parent.children[i] = next;
      next.parentNode = parent;
      const closeBtn = new FakeEl('button', doc);
      closeBtn.id = 'commands-close';
      realEls.set('commands-close', closeBtn);
      next.appendChild(closeBtn);
    };
    return card;
  }

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    Object.defineProperty(el, 'innerHTML', {
      get() { return this._html || ''; },
      set(html) {
        this._html = html;
        if (html.includes('id="commands-modal"')) {
          const modal = new FakeEl('div', doc);
          modal.id = 'commands-modal';
          modal.className = 'modal hidden';
          const card = makeCard(html);
          modal.appendChild(card);
          modal.querySelector = (s) => (s === '.modal-card' ? modal.children[0] : null);
          if (!realEls.has('commands-modal')) realEls.set('commands-modal', modal);
          modal.parentNode = this;
          this.children = [modal];
          this.querySelector = (s) => (s === '.modal-card' ? card : null);
        }
      },
    });
    return el;
  };

  const origBodyAppend = doc.body.appendChild.bind(doc.body);
  doc.body.appendChild = (c) => {
    if (c && c.parentNode) c.parentNode.removeChild(c);
    return origBodyAppend(c);
  };

  loadClassic(env, 'commands.js');
  return { env, win, doc, realEls, registered, getApplied: () => applied };
}

test('commands: registers i18n, exposes all pkexec commands, escapes HTML, opens/rerenders/closes modal', () => {
  const s = setupCommands({ withT: true });
  assert.equal(s.registered.length, 1);
  assert.ok(s.win.RogCommands.length >= 10);
  assert.ok(s.win.RogCommands.every((c) => c.argv.startsWith('pkexec ') && c.what && c.why));

  // Open modal -> creates modal, removes hidden, applies i18n, escapes <disk>
  s.win.openCommands();
  const modal = s.realEls.get('commands-modal');
  assert.ok(modal);
  assert.equal(modal.classList.contains('hidden'), false);
  assert.match(modal.children[0].innerHTML, /&lt;disk&gt;/);
  assert.doesNotMatch(modal.children[0].innerHTML, /\/dev\/<disk>/);
  assert.ok(s.getApplied() >= 1);

  // Language change while open triggers rerender
  const before = s.getApplied();
  s.win.i18n.set('es');
  assert.ok(s.getApplied() > before);

  // Close via close button
  s.realEls.get('commands-close').click();
  assert.equal(modal.classList.contains('hidden'), true);

  // Language change while hidden does NOT rerender
  const afterClose = s.getApplied();
  s.win.i18n.set('fr');
  assert.equal(s.getApplied(), afterClose);

  // Reopen reuses existing modal; backdrop click closes it
  s.win.openCommands();
  assert.equal(s.realEls.get('commands-modal'), modal);
  assert.equal(modal.classList.contains('hidden'), false);
  modal.dispatchEvent({ type: 'click', target: modal });
  assert.equal(modal.classList.contains('hidden'), true);

  // Explicit closeCommands also works without throwing
  s.win.closeCommands();
  assert.equal(modal.classList.contains('hidden'), true);
});

/* ==================== overlay.js ==================== */

function setupOverlay(opts = {}) {
  let now = 1_800_000_000_000;
  const fits = [];
  const observers = [];
  let onConfig = null;
  let onDown = null;
  const warnings = [];
  const rog = {
    onOverlayConfig: (fn) => { onConfig = fn; },
    onBackendDown: (fn) => { onDown = fn; },
  };
  if (opts.withFit !== false) rog.overlayFit = (s) => fits.push(clone(s));
  if (opts.withStats === false) rog.onStats = undefined;

  const env = createEnv({ lang: opts.lang || 'en', localStorage: { lang: opts.lang || 'en' }, rog });
  env.window.console = { ...console, warn: (...a) => warnings.push(a.join(' ')) };
  env.window.Date = class extends Date { static now() { return now; } };
  if (opts.withObserver === false) {
    env.window.ResizeObserver = undefined;
  } else {
    env.window.ResizeObserver = class {
      constructor(cb) { observers.push(cb); }
      observe() {}
      disconnect() {}
    };
  }

  const card = env.document.createElement('div');
  card.className = 'card ovc skin-mango';
  card.rect = { width: 240.2, height: 50.1 };
  card.getBoundingClientRect = () => card.rect;
  env.el('rows').replaceChildren = function (...cs) { this.children = cs; };
  env.document.querySelector = (sel) => (sel === '.card' ? card : null);

  env.load('overlay-metrics.js', 'overlay-view.js', 'overlay.js');
  const mark = () => card.children.find((c) => c.id === 'stale-mark') || null;
  const rowIds = () => env.el('rows').children.map((r) => r.dataset.row);
  return {
    env, card, fits, warnings, mark, rowIds,
    advance: (ms) => { now += ms; env.tick(); },
    fireResize: () => observers.forEach((cb) => cb([])),
    config: (cfg) => onConfig(cfg),
    down: () => onDown && onDown(),
    now: () => now,
  };
}

test('overlay: stats, config updates, stale lifecycle, backendDown, and overlayFit reporting', () => {
  const o = setupOverlay();
  assert.equal(o.env.document.documentElement.style.getPropertyValue('--scale'), '1.25');

  const snap = (extra = {}) => ({
    ts: o.now() / 1000, asus_profile: 'balanced',
    cpu: { usage: 30, avg: 55, freq_ghz: 4.2 },
    gpu: { active: { temp: 50, util: 10, power: 15, clock_mhz: 1800 } },
    fans: [{ label: 'cpu_fan', rpm: 2800 }], fps: 120, rapl_available: true, cpu_watts: 20,
    ...extra,
  });

  // Live stats update
  o.env.pushStats(snap());
  assert.equal(o.env.el('prof').textContent, 'BALANCED');
  assert.deepEqual(o.rowIds(), ['cpu', 'gpu', 'fps', 'fan']);
  assert.equal(o.mark(), null);

  // Config update changes metrics, order, skin, temp colors, and scale
  o.config({ metrics: ['cpu_temp', 'gpu_temp'], order: ['gpu', 'cpu'], skin: 'compact', scale: 'XL', temp_colors: { cpu: [70, 85, 92], gpu: [60, 75, 83] } });
  assert.deepEqual(o.rowIds(), ['gpu', 'cpu']);
  assert.equal(o.card.className, 'card ovc skin-compact');
  assert.equal(o.env.document.documentElement.style.getPropertyValue('--scale'), '2');

  // Stale threshold: 5.9 s stays live, 6.1 s dims + shows NO DATA mark without duplicating
  o.advance(5900);
  assert.equal(o.mark(), null);
  o.advance(200);
  assert.equal(o.card.style.opacity, '0.4');
  assert.equal(o.mark().textContent, 'NO DATA · 6 s');
  o.advance(1000);
  assert.equal(o.card.children.filter((c) => c.id === 'stale-mark').length, 1);

  // Fresh sample clears stale state; hidden window ignores stale check
  o.env.pushStats(snap());
  assert.equal(o.mark(), null);
  assert.equal(o.card.style.opacity, '');
  o.env.document.hidden = true;
  o.advance(10_000);
  assert.equal(o.mark(), null);
  o.env.document.hidden = false;
  o.env.document.dispatchEvent({ type: 'visibilitychange' });
  o.advance(100);
  assert.equal(o.mark(), null);

  // Backend down marks stale immediately
  o.down();
  assert.ok(o.mark());
  assert.equal(o.card.style.opacity, '0.4');

  // Fit reporting rounds up, deduplicates, and updates on size change
  o.fireResize();
  o.fireResize();
  assert.deepEqual(o.fits, [{ width: 241, height: 51 }]);
  o.card.rect = { width: 190, height: 88 };
  o.fireResize();
  assert.deepEqual(o.fits[1], { width: 190, height: 88 });
});

test('overlay: handles missing onStats, ResizeObserver, and overlayFit without throwing', () => {
  const o = setupOverlay({ withStats: false, withObserver: false, withFit: false });
  assert.ok(o.warnings.some((w) => w.includes('onStats')));
  assert.doesNotThrow(() => o.fireResize());
});

/* ==================== overlay-editor.js ==================== */

function setupOverlayEditor(opts = {}) {
  const setOverlayCalls = [];
  const toasts = [];
  const dialogs = [];
  let onStateCb = null;
  let relaunched = false;
  let compatResult = { ok: true, restart: true };
  let fpsResult = { ok: true, enabled: true };
  let gameResult = { ok: true, enabled: true };
  let setOverlayResult = { ok: true };
  const mangohud = opts.mangohud !== false;

  const rog = {
    setOverlay: (p) => { setOverlayCalls.push(clone(p)); return Promise.resolve(setOverlayResult); },
    listDisplays: () => Promise.resolve({
      ok: true, active: 0,
      displays: [{ index: 0, width: 1920, height: 1080, name: 'eDP-1', primary: true }],
      mode: { session: 'wayland', xwayland: true, x11Active: false, compat: false },
      offsetRange: { x: [-200, 200], y: [-100, 100] },
      placement: { width: 1920, height: 1080, size: { width: 200, height: 100 }, base: { x: 1700, y: 20 } },
    }),
    getFpsLogging: () => Promise.resolve({ enabled: false, mangohud }),
    setFpsLogging: () => Promise.resolve(fpsResult),
    getGameMode: () => Promise.resolve({ enabled: false, mangohud, missing: ['fans'] }),
    setGameMode: () => Promise.resolve(gameResult),
    setOverlayCompat: () => Promise.resolve(compatResult),
    relaunchApp: () => { relaunched = true; },
    onOverlayState: (cb) => { onStateCb = cb; },
  };

  const env = createEnv({ lang: 'en', localStorage: opts.localStorage || {}, rog });
  const win = env.window;
  const doc = env.document;
  win.$ = (id) => doc.getElementById(id);
  win.t = (k, v) => (v ? `${k}:${JSON.stringify(v)}` : k);
  win.toast = (m) => toasts.push(m);
  win.rogChoiceDialog = (cfg) => { dialogs.push(cfg); return Promise.resolve({ choice: 'ok' }); };
  win.closeControlMenus = () => {};
  win.Option = class { constructor(label, value) { this.label = label; this.value = value; } };
  win.lastStats = opts.lastStats || null;

  // FakeEl.replaceChildren drops arguments; restore real child replacement for dynamic containers.
  for (const id of ['overlay-display', 'ov-scale', 'ov-skin', 'ov-metrics', 'ov-preview-rows']) {
    env.el(id).replaceChildren = function (...cs) { this.children = cs; };
  }
  // Enable real querySelectorAll for segmented buttons (#ov-scale, #ov-skin).
  attachTreeQuery(env.el('ov-scale'));
  attachTreeQuery(env.el('ov-skin'));
  env.el('ov-place-map').setPointerCapture = () => {};
  env.el('ov-place-map').getBoundingClientRect = () => ({ left: 0, top: 0, width: 280, height: 158 });
  env.el('overlay-modal').classList.add('hidden');
  env.el('confirm-modal').classList.add('hidden');

  env.load('overlay-metrics.js', 'overlay-view.js', 'overlay-prefs.js', 'overlay-editor.js');
  return {
    env, win, doc, setOverlayCalls, toasts, dialogs,
    setState: (enabled) => onStateCb({ enabled }),
    wasRelaunched: () => relaunched,
    setOverlayRes: (r) => { setOverlayResult = r; },
    setFpsRes: (r) => { fpsResult = r; },
    setGameRes: (r) => { gameResult = r; },
    setCompatRes: (r) => { compatResult = r; },
  };
}

test('overlay-editor: toggles, shortcut, modal controls, presets/scale/skin/metrics/order, placement map, and save', async () => {
  const s = setupOverlayEditor();
  await flush();
  // Initial pushOverlay on load
  assert.equal(s.setOverlayCalls.length, 1);
  assert.equal(s.setOverlayCalls[0].enabled, false);

  // Toggle button + Ctrl+Shift+O + external state event
  s.env.el('overlay-toggle').click();
  await flush();
  assert.equal(s.setOverlayCalls.at(-1).enabled, true);
  assert.equal(s.env.el('overlay-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(s.env.el('overlay-toggle').classList.contains('active'), true);

  s.win.dispatchEvent({ type: 'keydown', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, code: 'KeyO', key: 'O' });
  await flush();
  assert.equal(s.setOverlayCalls.at(-1).enabled, false);

  s.setState(true);
  assert.equal(s.env.el('overlay-enabled').checked, true);

  // Open modal -> populates display list, scale/skin buttons, metrics rows, preview
  const opener = s.env.el('overlay-settings');
  let restoredFocus = false;
  opener.focus = () => { restoredFocus = true; };
  s.doc.activeElement = opener;
  opener.click();
  await flush();
  await flush();

  assert.equal(s.env.el('overlay-modal').classList.contains('hidden'), false);
  assert.equal(s.env.el('overlay-display').children.length, 1);
  assert.equal(s.env.el('ov-preview-src').textContent, 'overlay.preview_sample');

  // Scale & skin selection (dispatch on host because FakeEl does not bubble events)
  const xlBtn = s.env.el('ov-scale').querySelectorAll('[data-scale]').find((b) => b.dataset.scale === 'XL');
  s.env.el('ov-scale').dispatchEvent({ type: 'click', target: { closest: (sel) => (sel === '[data-scale]' ? xlBtn : null) } });
  await flush();
  assert.equal(s.setOverlayCalls.at(-1).scale, 'XL');
  assert.equal(xlBtn.getAttribute('aria-pressed'), 'true');

  const skinBtn = s.env.el('ov-skin').querySelectorAll('[data-skin]').find((b) => b.dataset.skin === 'compact');
  s.env.el('ov-skin').dispatchEvent({ type: 'click', target: { closest: (sel) => (sel === '[data-skin]' ? skinBtn : null) } });
  await flush();
  assert.equal(s.setOverlayCalls.at(-1).skin, 'compact');

  // Display, corner, offset clamping, and reset
  s.env.el('overlay-display').dispatchEvent({ type: 'change', target: { value: '0' } });
  s.env.el('overlay-corner').dispatchEvent({ type: 'change', target: { value: 'bottom-left' } });
  const offX = { value: '999' };
  s.env.el('overlay-offset-x').dispatchEvent({ type: 'change', target: offX });
  await flush();
  assert.equal(offX.value, 200);
  assert.equal(s.setOverlayCalls.at(-1).offsetX, 200);
  assert.equal(s.setOverlayCalls.at(-1).corner, 'bottom-left');

  s.env.el('overlay-offset-reset').click();
  await flush();
  assert.equal(s.setOverlayCalls.at(-1).offsetX, 0);
  assert.equal(s.setOverlayCalls.at(-1).offsetY, 0);

  // Placement map drag & arrow-key nudge
  const map = s.env.el('ov-place-map');
  const box = s.env.el('ov-place-box');
  map.dispatchEvent({ type: 'pointerdown', button: 0, pointerId: 1, clientX: 50, clientY: 50, target: map });
  map.dispatchEvent({ type: 'pointermove', pointerId: 1, clientX: 70, clientY: 60 });
  map.dispatchEvent({ type: 'pointerup', pointerId: 1 });
  await flush();
  assert.equal(typeof s.setOverlayCalls.at(-1).offsetX, 'number');

  box.dispatchEvent({ type: 'keydown', key: 'ArrowLeft', shiftKey: true });
  await flush();
  assert.equal(s.setOverlayCalls.at(-1).offsetX, Math.max(-200, s.setOverlayCalls.at(-2).offsetX - 50));

  // Metric checkbox toggle & row reorder
  s.env.el('ov-metrics').dispatchEvent({ type: 'change', target: { dataset: { metric: 'ram' }, checked: true } });
  await flush();
  assert.ok(s.setOverlayCalls.at(-1).metrics.includes('ram'));

  const moveBtn = { id: 'ov-mv-gpu-up', dataset: { row: 'gpu', move: '-1' }, disabled: false };
  s.env.el('ov-metrics').dispatchEvent({
    type: 'click',
    target: { closest: (sel) => (sel === '[data-move]' ? moveBtn : null) },
  });
  await flush();
  assert.equal(s.setOverlayCalls.at(-1).order[0], 'gpu');

  // Live stats update preview text while modal is open
  s.env.pushStats({ asus_profile: 'performance', cpu: { avg: 60 }, gpu: { active: { temp: 55 } } });
  assert.equal(s.env.el('ov-preview-src').textContent, 'overlay.preview_live');

  // Compat toggle & notice action trigger restart dialog -> relaunchApp
  s.env.el('overlay-compat').dispatchEvent({ type: 'change', target: { checked: true } });
  await flush();
  await flush();
  assert.equal(s.dialogs.length, 1);
  assert.equal(s.wasRelaunched(), true);

  s.env.el('overlay-notice-action').dispatchEvent({ type: 'click', currentTarget: { dataset: { action: 'restart' } } });
  await flush();
  assert.equal(s.dialogs.length, 2);

  // MangoHud toggles: ok & rollback on failure
  const fpsEl = { checked: true };
  s.env.el('fps-logging').dispatchEvent({ type: 'change', target: fpsEl });
  await flush();
  assert.equal(s.toasts.at(-1), 'overlay.fps_on');

  s.setGameRes({ ok: false });
  const gameEl = { checked: true };
  s.env.el('game-mode').dispatchEvent({ type: 'change', target: gameEl });
  await flush();
  assert.equal(gameEl.checked, false);
  assert.equal(s.toasts.at(-1), 'overlay.mango_failed');

  // setOverlay failure shows toast
  s.setOverlayRes({ ok: false });
  s.env.el('overlay-enabled').dispatchEvent({ type: 'change', target: { checked: false } });
  await flush();
  assert.equal(s.toasts.at(-1), 'toast.overlay_failed');

  // Escape closes modal and restores focus
  s.win.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(s.env.el('overlay-modal').classList.contains('hidden'), true);
  assert.equal(restoredFocus, true);
});

test('overlay-editor: disables MangoHud controls when MangoHud is missing', async () => {
  const s = setupOverlayEditor({ mangohud: false });
  s.env.el('overlay-btn').click();
  await flush();
  await flush();
  assert.equal(s.env.el('fps-logging').disabled, true);
  assert.equal(s.env.el('game-mode').disabled, true);
  assert.equal(s.env.el('fps-note').textContent, 'overlay.no_mangohud');
  s.env.el('overlay-close').click();
  assert.equal(s.env.el('overlay-modal').classList.contains('hidden'), true);
});
