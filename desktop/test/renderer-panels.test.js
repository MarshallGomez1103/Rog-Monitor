'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, FakeEl } = require('./helpers/dom-shim');

// Small local selector helper so innerHTML-driven scripts get real wired children
// without touching desktop/test/helpers/dom-shim.js.
function withQueryMap(el, bySel = {}, allBySel = {}) {
  const origQ = el.querySelector.bind(el);
  const origQA = el.querySelectorAll.bind(el);
  el.querySelector = (sel) => (sel in bySel ? bySel[sel] : origQ(sel));
  el.querySelectorAll = (sel) => (sel in allBySel ? allBySel[sel] : origQA(sel));
  return el;
}

function makeEl(doc, tag = 'div', attrs = {}) {
  const el = new FakeEl(tag, doc);
  Object.assign(el, attrs);
  return el;
}

function flushMicrotasks(n = 6) {
  let p = Promise.resolve();
  for (let i = 0; i < n; i++) p = p.then(() => {});
  return p;
}

function createPanelEnv(opts = {}) {
  const env = createEnv(opts);
  const flashes = [];
  const toasts = [];
  const cssVars = {
    '--accent': '#f25c3d',
    '--accent2': '#3da0f2',
    '--cold': '#4fc3f7',
    '--hot': '#ff5252',
    '--okstate': '#4cc38a',
    '--dim': '#8a8a8a',
    '--hair': '#333333',
    '--chart-grid': '#2a2a2a',
    '--chart-3': '#4cc38a',
    '--bg': '#0b0d10',
    ...(opts.cssVars || {}),
  };
  const i18nStore = {};
  const baseI18n = env.window.i18n;
  const origRegister = baseI18n.register;
  baseI18n.register = (map) => {
    Object.assign(i18nStore, map);
    if (typeof origRegister === 'function') origRegister(map);
  };
  const translate = (key, vars) => {
    const lang = baseI18n.get();
    const entry = i18nStore[key];
    let s = key;
    if (typeof entry === 'string') s = entry;
    else if (entry && typeof entry === 'object') s = entry[lang] || entry.en || entry.es || key;
    else if (i18nStore[lang] && i18nStore[lang][key]) s = i18nStore[lang][key];
    else if (i18nStore.en && i18nStore.en[key]) s = i18nStore.en[key];
    else if (i18nStore.es && i18nStore.es[key]) s = i18nStore.es[key];
    if (vars && typeof s === 'string') {
      Object.keys(vars).forEach((k) => { s = s.replaceAll(`{${k}}`, String(vars[k])); });
    }
    return s;
  };
  baseI18n.t = translate;

  env.window.t = translate;
  env.window.cssVar = (k) => cssVars[k] || '';
  env.window.fmt = (v, d = 1, fb = '--') => (v == null || Number.isNaN(Number(v)) ? fb : Number(v).toFixed(d));
  env.window.escapeHtml = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  env.window.flash = (msg) => flashes.push(msg);
  env.window.toast = (msg) => toasts.push(msg);
  env.window.RogUiUtils = {
    escapeHtml: (s) => env.window.escapeHtml(s),
    lsGet: (k, fb) => { const v = env.localStorage.getItem(k); return v === null ? fb : v; },
    lsSet: (k, v) => env.localStorage.setItem(k, String(v)),
    chartFlat: () => !!opts.flatChart,
    dot: (ctx, x, y, r) => ctx.arc(x, y, r, 0, Math.PI * 2),
    areaFill: (ctx, y0, y1, color, a) => {
      const g = ctx.createLinearGradient(0, y0, 0, y1);
      if (g && g.addColorStop) { g.addColorStop(0, color + a); g.addColorStop(1, color + '00'); }
      return g;
    },
  };
  env.flashes = flashes;
  env.toasts = toasts;
  return env;
}

/* ============================================================================
   roadmap.js
   ============================================================================ */
describe('roadmap.js', () => {
  it('fills modal on load, renders done/todo/current sections, expands items, switches lang, opens & closes', () => {
    const env = createPanelEnv({ lang: 'es' });
    const modal = env.el('roadmap-modal');
    modal.classList.add('hidden');
    const card = makeEl(env.document, 'div', { className: 'modal-card roadmap-card' });
    const closeBtn = makeEl(env.document, 'button');
    const head1 = makeEl(env.document, 'div', { className: 'roadmap-item-head' });
    const item1 = makeEl(env.document, 'div', { className: 'roadmap-item' });
    head1.closest = (sel) => (sel === '.roadmap-item' ? item1 : null);
    const head2 = makeEl(env.document, 'div', { className: 'roadmap-item-head' });
    head2.closest = () => null;
    const timeline = makeEl(env.document, 'div', { className: 'roadmap-timeline' });

    withQueryMap(card, { '#roadmap-close': closeBtn });
    withQueryMap(modal, { '.modal-card': card }, { '.roadmap-item-head': [head1, head2] });
    withQueryMap(card, { '#roadmap-close': closeBtn, '.roadmap-timeline': timeline });

    env.load('roadmap.js');

    assert.match(card.innerHTML, /HECHO ▲/);
    assert.match(card.innerHTML, /POR HACER ▼/);
    assert.match(card.innerHTML, /roadmap-current-list/);
    assert.match(card.innerHTML, /v1/);

    // Expand toggle via click, Enter, and Space
    head1.click();
    assert.equal(item1.classList.contains('open'), true);
    assert.equal(head1.getAttribute('aria-expanded'), 'true');
    head1.dispatchEvent({ type: 'keydown', key: 'Enter' });
    assert.equal(item1.classList.contains('open'), false);
    assert.equal(head1.getAttribute('aria-expanded'), 'false');
    head1.dispatchEvent({ type: 'keydown', key: ' ' });
    assert.equal(item1.classList.contains('open'), true);
    head2.click(); // null closest() branch

    // Open via topbar button and close via close button
    env.el('roadmap-btn').click();
    assert.equal(modal.classList.contains('hidden'), false);
    closeBtn.click();
    assert.equal(modal.classList.contains('hidden'), true);

    // Open via delegated document click
    const delegatedTarget = makeEl(env.document, 'span');
    delegatedTarget.closest = (sel) => (sel === '#roadmap-btn' ? env.el('roadmap-btn') : null);
    env.document.dispatchEvent({ type: 'click', target: delegatedTarget });
    assert.equal(modal.classList.contains('hidden'), false);

    // Close via overlay click
    modal.dispatchEvent({ type: 'click', target: modal });
    assert.equal(modal.classList.contains('hidden'), true);

    // Re-render on language change
    env.window.i18n.set('en');
    assert.match(card.innerHTML, /DONE ▲/);
    assert.match(card.innerHTML, /TO DO ▼/);
    env.window.i18n.set('fr');
    assert.match(card.innerHTML, /FAIT ▲/);

    // Direct helper checks (_loc fallback & _escHtml)
    assert.equal(env.run("_loc({ es: 'hola' })"), 'hola');
    assert.equal(env.run("_loc('literal')"), 'literal');
    assert.equal(env.run('_loc(null)'), '');
    assert.equal(env.run("_loc({ de: 'hallo' })"), 'hallo');
    assert.equal(env.run("_escHtml('<b>\"&</b>')"), '&lt;b&gt;&quot;&amp;&lt;/b&gt;');
  });

  it('creates modal-card when missing and falls back cleanly if fill fails', () => {
    const env = createPanelEnv({ lang: 'en' });
    const modal = env.el('roadmap-modal');
    modal.classList.add('hidden');
    let firstQuery = true;
    const createdCard = makeEl(env.document, 'div');
    const closeBtn = makeEl(env.document, 'button');
    withQueryMap(createdCard, { '#roadmap-close': closeBtn });
    modal.querySelector = (sel) => {
      if (sel === '.modal-card') {
        if (firstQuery) { firstQuery = false; return null; }
        return createdCard;
      }
      return null;
    };
    env.document.createElement = () => createdCard;
    env.load('roadmap.js');
    assert.match(createdCard.innerHTML, /HECHO ▲/);
    env.window.i18n.set('en');
    assert.match(createdCard.innerHTML, /DONE ▲/);

    // Force openRoadmapModal error fallback branch
    modal.querySelector = () => { throw new Error('boom'); };
    assert.throws(() => env.run('openRoadmapModal()'), /boom/);

    // Card present but querySelector('.roadmap-timeline') throws
    const badCard = makeEl(env.document, 'div');
    badCard.querySelector = (sel) => {
      if (sel === '.roadmap-timeline') throw new Error('render-fail');
      if (sel === '#roadmap-close') return closeBtn;
      return null;
    };
    modal.querySelector = (sel) => (sel === '.modal-card' ? badCard : null);
    env.run('openRoadmapModal()');
    assert.equal(modal.classList.contains('hidden'), false);
    assert.match(badCard.innerHTML, /No se pudo cargar/);
    closeBtn.click();
    assert.equal(modal.classList.contains('hidden'), true);
  });
});

/* ============================================================================
   game-session.js
   ============================================================================ */
describe('game-session.js', () => {
  const sampleSessionA = {
    id: 's1',
    baseline: true,
    started_at: '2026-12-01T12:00:00Z',
    game: { name: 'Cyberpunk' },
    note: 'stock',
    samples: [
      { t: 0, cpu_temp: 70, gpu_temp: 65, cpu_watts: 30, gpu_watts: 80, gpu_util: 90, ram_percent: 50, fan_cpu_rpm: 3000, fan_gpu_rpm: 3100, fan_mid_rpm: 2800 },
      { t: 10, cpu_temp: 80, gpu_temp: 75, cpu_watts: 40, gpu_watts: 95, gpu_util: 95, ram_percent: 55, fan_cpu_rpm: 3400, fan_gpu_rpm: 3500, fan_mid_rpm: 3200 },
      { t: 20, cpu_temp: 85, gpu_temp: 78, cpu_watts: 45, gpu_watts: 100, gpu_util: 99, ram_percent: 60, fan_cpu_rpm: 3800, fan_gpu_rpm: 3900, fan_mid_rpm: 3600 },
    ],
    summary: {
      _duration_s: 125,
      _energy_wh: { cpu: 12.5, gpu: 37.5, total: 50 },
      cpu_temp: { min: 70, avg: 78.3, max: 85 },
      gpu_temp: { min: 65, avg: 72.7, max: 78 },
      cpu_watts: { min: 30, avg: 38.3, max: 45 },
      gpu_watts: { min: 80, avg: 91.7, max: 100 },
      gpu_util: { min: 90, avg: 94.7, max: 99 },
      ram_percent: { min: 50, avg: 55, max: 60 },
      fan_cpu_rpm: { min: 3000, avg: 3400, max: 3800 },
      fan_gpu_rpm: { min: 3100, avg: 3500, max: 3900 },
      fan_mid_rpm: { min: 2800, avg: 3200, max: 3600 },
    },
  };
  const sampleSessionB = {
    ...sampleSessionA,
    id: 's2',
    baseline: false,
    game: { name: 'Cyberpunk' },
    samples: sampleSessionA.samples.map((s) => ({ ...s, cpu_temp: s.cpu_temp - 5, gpu_temp: s.gpu_temp - 4 })),
    summary: { ...sampleSessionA.summary, _energy_wh: { cpu: 10, gpu: 30, total: 40 } },
  };
  const sampleCompare = {
    ok: true,
    verdict: 'better',
    headline_diff_percent: -6,
    a: { game: { name: 'Cyberpunk' }, energy_wh: { total: 50 } },
    b: { game: { name: 'Cyberpunk' }, energy_wh: { total: 40 } },
    diffs: {
      cpu_temp: { a_avg: 78, b_avg: 73, diff_percent: -6 },
      gpu_temp: { a_avg: 73, b_avg: 69, diff_percent: -5 },
      cpu_watts: { a_avg: 38, b_avg: 32, diff_percent: -16 },
      gpu_watts: { a_avg: 92, b_avg: 80, diff_percent: -13 },
      gpu_util: { a_avg: 95, b_avg: 95, diff_percent: 0 },
      ram_percent: { a_avg: 55, b_avg: 55, diff_percent: null },
      fan_cpu_rpm: { a_avg: 3400, b_avg: 3900, diff_percent: 15 },
      fan_gpu_rpm: { a_avg: 3500, b_avg: 3500, diff_percent: 0 },
      fan_mid_rpm: { a_avg: 3200, b_avg: 3200, diff_percent: 0 },
    },
  };

  function setupGsDom(env) {
    const controls = makeEl(env.document, 'div');
    const bodyEl = env.el('gs-body');
    const listEl = env.el('gs-list');
    const gridEl = env.el('gs-metric-grid');
    const costEl = env.el('gs-cost');
    const noteEl = env.el('gs-note');
    const startBtn = makeEl(env.document, 'button');
    const stopBtn = makeEl(env.document, 'button');
    const backBtn = makeEl(env.document, 'button');
    const openCompareBtn = makeEl(env.document, 'button');
    const compareRunBtn = makeEl(env.document, 'button');
    const pickA = makeEl(env.document, 'select', { value: 's1', selectedIndex: 0 });
    const pickB = makeEl(env.document, 'select', { value: 's2', selectedIndex: 1 });
    const kwhInput = makeEl(env.document, 'input', { value: '0.20' });
    const copInput = makeEl(env.document, 'input', { value: '900' });
    const amountEl = makeEl(env.document, 'b');
    const noteTa = makeEl(env.document, 'textarea', { value: 'undervolt -50mV' });
    const noteStatus = makeEl(env.document, 'span');
    const recNodes = ['badge', 'hint', 'gameLbl', 'game', 'cpu', 'gpu', 'gpuw', 'gpuu', 'stop'].map((k) =>
      makeEl(env.document, 'span', { dataset: { rec: k } })
    );
    const createdBtn = makeEl(env.document, 'button');
    const createdModal = makeEl(env.document, 'div');
    const closeBtn = makeEl(env.document, 'button');
    const withCanvasCtx = (c) => {
      const grad = { addColorStop() {} };
      const ctx = new Proxy({ createLinearGradient: () => grad, measureText: () => ({ width: 0 }) }, {
        get: (t, k) => (k in t ? t[k] : (t[k] = () => {})),
        set: (t, k, v) => { t[k] = v; return true; },
      });
      c.getContext = () => ctx;
      return c;
    };
    const zoomCanvas = withCanvasCtx(makeEl(env.document, 'canvas', { width: 600, height: 200 }));
    const zoomTip = makeEl(env.document, 'div');
    const zoomIn = makeEl(env.document, 'button');
    const zoomOut = makeEl(env.document, 'button');
    const zoomReset = makeEl(env.document, 'button');
    const zoomClose = makeEl(env.document, 'button');
    const zoomTitle = makeEl(env.document, 'h3');
    const zoomHint = makeEl(env.document, 'p');

    const origQS = env.document.querySelector.bind(env.document);
    env.document.querySelector = (sel) => (sel === '#topbar .controls' ? controls : origQS(sel));
    let injectedBtn = null;
    const origGetById = env.document.getElementById.bind(env.document);
    env.document.getElementById = (id) => {
      if (id === 'game-session-btn') return injectedBtn;
      return origGetById(id);
    };
    const origCreate = env.document.createElement.bind(env.document);
    env.document.createElement = (tag) => {
      const el = origCreate(tag);
      if (tag === 'button') {
        const origSetAttr = el.setAttribute.bind(el);
        el.setAttribute = (k, v) => { origSetAttr(k, v); };
        Object.defineProperty(el, 'id', {
          configurable: true,
          get() { return this._gsId || ''; },
          set(v) { this._gsId = v; if (v === 'game-session-btn') injectedBtn = el; },
        });
      }
      if (tag === 'div') {
        withQueryMap(el, {
          '#gs-close': closeBtn,
          '#gs-zoom-close': zoomClose,
          '#gs-zoom-canvas': zoomCanvas,
          '#gs-zoom-tip': zoomTip,
          '#gs-zoom-in': zoomIn,
          '#gs-zoom-out': zoomOut,
          '#gs-zoom-reset': zoomReset,
          '#gs-zoom-title': zoomTitle,
          '#gs-zoom-hint': zoomHint,
          '.gs-tip': makeEl(env.document, 'div'),
          'canvas': withCanvasCtx(makeEl(env.document, 'canvas', { width: 300, height: 100 })),
        });
      }
      return el;
    };

    const rowMap = {};
    const makeRow = () => {
      const open = makeEl(env.document, 'button');
      const cmp = makeEl(env.document, 'button');
      const del = makeEl(env.document, 'button');
      const row = makeEl(env.document, 'div');
      withQueryMap(row, { '.gs-row-open': open, '.gs-row-compare': cmp, '.gs-row-delete': del });
      return { row, open, cmp, del };
    };
    rowMap.s1 = makeRow();
    rowMap.s2 = makeRow();
    const listHtml = { value: '' };
    const rowBtns = [rowMap.s1, rowMap.s2].flatMap((r) => [r.open, r.cmp, r.del]);
    Object.defineProperty(listEl, 'innerHTML', {
      configurable: true,
      get() { return listHtml.value; },
      set(v) { listHtml.value = String(v); rowBtns.forEach((b) => { b.listeners = {}; }); },
    });
    withQueryMap(listEl, {
      '[data-sid="s1"]': rowMap.s1.row,
      '[data-sid="s2"]': rowMap.s2.row,
    });

    withQueryMap(costEl, { '#gs-kwh': kwhInput, '#gs-cop': copInput, '#gs-cost-amount': amountEl });
    withQueryMap(noteEl, { '#gs-note-text': noteTa, '#gs-note-status': noteStatus });

    const cmpMinis = ['cpu_temp', 'gpu_temp'].map((m) => {
      const el = makeEl(env.document, 'div');
      el.setAttribute('data-metric', m);
      return el;
    });
    const cmpRows = ['cpu_watts'].map((m) => {
      const el = makeEl(env.document, 'tr');
      el.setAttribute('data-metric', m);
      return el;
    });
    const cmpCanvases = ['cpu_temp', 'gpu_temp'].map((m, i) => {
      const c = withCanvasCtx(makeEl(env.document, 'canvas', { width: 200, height: 80 }));
      c.setAttribute('data-metric', m);
      c.setAttribute('data-side', i === 0 ? 'a' : 'b');
      return c;
    });

    const origHtml = { value: '' };
    const resetButtons = [startBtn, stopBtn, backBtn, openCompareBtn, compareRunBtn, kwhInput, copInput, noteTa];
    Object.defineProperty(bodyEl, 'innerHTML', {
      configurable: true,
      get() { return origHtml.value; },
      set(v) {
        origHtml.value = String(v);
        resetButtons.forEach((b) => { b.listeners = {}; });
      },
    });
    withQueryMap(bodyEl, {
      '#gs-start': startBtn,
      '#gs-stop': stopBtn,
      '#gs-back': backBtn,
      '#gs-open-compare': openCompareBtn,
      '#gs-compare-run': compareRunBtn,
      '#gs-pick-a': pickA,
      '#gs-pick-b': pickB,
      '#gs-metric-grid': gridEl,
      '#gs-cost': costEl,
      '#gs-note': noteEl,
      '[data-rec]': null,
    }, {
      '[data-rec]': recNodes,
      '.gs-cmp-mini': cmpMinis,
      '.gs-cmp-row': cmpRows,
      '.gs-cmp-canvas': cmpCanvases,
    });

    return {
      controls, bodyEl, listEl, gridEl, costEl, noteEl, startBtn, stopBtn, backBtn,
      openCompareBtn, compareRunBtn, pickA, pickB, kwhInput, copInput, amountEl,
      noteTa, noteStatus, recNodes, rowMap, cmpMinis, cmpRows, cmpCanvases, zoomCanvas, zoomTip,
      zoomIn, zoomOut, zoomReset, zoomClose, zoomTitle, zoomHint, closeBtn,
    };
  }

  it('shows pending wiring warning when gameSessionStart IPC bridge is missing', () => {
    const env = createPanelEnv({ lang: 'en', rog: { gameSessionStart: undefined } });
    const dom = setupGsDom(env);
    env.load('game-session.js');
    env.window.RogGameSession.init();
    const topBtn = dom.controls.children[0];
    assert.ok(topBtn);
    topBtn.click();
    assert.match(dom.bodyEl.innerHTML, /not wired up/i);
  });

  it('exercises start, live sample, stop, summary, cost (COP), note, zoom, list, compare & delete flows', async () => {
    let sessions = [sampleSessionA, sampleSessionB];
    const calls = { start: 0, sample: 0, stop: 0, list: 0, get: [], compare: [], baseline: 0, del: [], note: [], recording: [] };
    let noteFail = false;
    let startFail = false;
    let baselineId = 's1';
    let compareRes = sampleCompare;

    const env = createPanelEnv({
      lang: 'en',
      rog: {
        async gameSessionStart() {
          calls.start++;
          if (startFail) return { ok: false, err: 'start-denied' };
          return { ok: true, session_id: 'live-1', baseline: true };
        },
        async gameSessionSample() { calls.sample++; return { ok: true, count: calls.sample }; },
        async gameSessionStop() { calls.stop++; return { ok: true, session: sampleSessionA }; },
        async gameSessionList() { calls.list++; return { ok: true, sessions }; },
        async gameSessionGet(id) {
          calls.get.push(id);
          return id === 's2' ? { ok: true, session: sampleSessionB } : { ok: true, session: sampleSessionA };
        },
        async gameSessionCompare(a, b) { calls.compare.push([a, b]); return compareRes; },
        async gameSessionBaseline() { calls.baseline++; return { ok: true, session_id: baselineId }; },
        async gameSessionDelete(id) { calls.del.push(id); sessions = sessions.filter((s) => s.id !== id); return { ok: true }; },
        async gameSessionNote(id, text) {
          calls.note.push([id, text]);
          if (noteFail) throw new Error('disk full');
          return { ok: true, note: text };
        },
        setRecording(on) { calls.recording.push(on); },
      },
    });
    env.window.navigator.language = 'es-CO';
    env.window.navigator.languages = ['es-CO'];
    const dom = setupGsDom(env);
    env.load('game-session.js');
    env.window.RogGameSession.init();

    // Open modal -> start view with empty list first
    sessions = [];
    dom.controls.children[0].click();
    await flushMicrotasks();
    assert.match(dom.listEl.innerHTML, /No saved sessions yet/);

    // Start fails -> flashes error
    startFail = true;
    dom.startBtn.click();
    await flushMicrotasks();
    assert.equal(env.flashes.at(-1), 'start-denied');
    startFail = false;

    // Start succeeds -> recording view -> live stats -> sample interval -> stop -> summary
    dom.startBtn.click();
    await flushMicrotasks();
    assert.equal(calls.start, 2);
    assert.equal(calls.sample, 1);
    assert.deepEqual(calls.recording, [true]);
    assert.equal(env.toasts.length, 1);

    // Push live stats while recording
    env.pushStats({
      cpu: { avg: 72 },
      gpu: { active: { temp: 68, power: 95, util: 98 } },
      procs: [{ name: 'hl2_linux' }],
    });
    assert.equal(dom.recNodes.find((n) => n.dataset.rec === 'game').textContent, 'hl2_linux');
    assert.match(dom.recNodes.find((n) => n.dataset.rec === 'cpu').textContent, /72/);

    // Closing modal while recording keeps view='recording'
    dom.closeBtn.click();
    // Reopen modal
    dom.controls.children[0].click();
    // Tick interval to sample again
    env.tick();
    assert.ok(calls.sample >= 2);

    // Stop session -> summary view
    dom.stopBtn.click();
    await flushMicrotasks();
    assert.equal(calls.stop, 1);
    assert.deepEqual(calls.recording, [true, false]);
    assert.match(dom.bodyEl.innerHTML, /Cyberpunk/);
    assert.equal(dom.gridEl.children.length, 9);

    // Cost input recomputation (USD + COP)
    assert.match(dom.costEl.innerHTML, /COP/);
    dom.kwhInput.value = '0.25';
    dom.kwhInput.dispatchEvent({ type: 'input' });
    dom.copInput.value = '1000';
    dom.copInput.dispatchEvent({ type: 'input' });
    assert.equal(env.localStorage.getItem('gs_cost_per_kwh'), '0.25');
    assert.equal(env.localStorage.getItem('gs_cost_cop_per_kwh'), '1000');

    // Note debounced save (success + failure)
    dom.noteTa.dispatchEvent({ type: 'input' });
    env.tick();
    await flushMicrotasks();
    assert.deepEqual(calls.note.at(-1), ['s1', 'undervolt -50mV']);
    assert.equal(dom.noteStatus.textContent, 'Note saved');

    noteFail = true;
    dom.noteTa.dispatchEvent({ type: 'input' });
    env.tick();
    await flushMicrotasks();
    assert.equal(dom.noteStatus.textContent, '');

    // Trigger hover & zoom modal on first summary metric card canvas
    const firstCard = dom.gridEl.children[0];
    const firstCanvas = firstCard.querySelector('canvas');
    firstCanvas.dispatchEvent({ type: 'mousemove', clientX: 60 });
    env.tick();
    firstCanvas.dispatchEvent({ type: 'mouseleave' });
    firstCanvas.click();
    assert.match(dom.zoomTitle.textContent, /CPU temp/);
    dom.zoomIn.click();
    dom.zoomOut.click();
    dom.zoomReset.click();
    dom.zoomCanvas.dispatchEvent({ type: 'wheel', clientX: 50, deltaY: -10 });
    dom.zoomCanvas.dispatchEvent({ type: 'mousedown', clientX: 20 });
    dom.zoomCanvas.dispatchEvent({ type: 'mousemove', clientX: 60 });
    env.window.dispatchEvent({ type: 'mouseup' });
    env.window.dispatchEvent({ type: 'resize' });
    env.window.dispatchEvent({ type: 'keydown', key: 'Escape' });

    // Back to start with 2 sessions -> compare picker, compare with baseline, open saved, delete
    sessions = [sampleSessionA, sampleSessionB];
    dom.backBtn.click();
    await flushMicrotasks();
    assert.match(dom.listEl.innerHTML, /BASELINE/);

    // Re-render start now that sessionsCache has 2 items so compare button appears
    dom.closeBtn.click();
    dom.controls.children[0].click();
    await flushMicrotasks();
    dom.openCompareBtn.click();
    assert.match(dom.bodyEl.innerHTML, /Compare sessions/);

    // Picking same id flashes error
    dom.pickA.value = 's1';
    dom.pickB.value = 's1';
    dom.compareRunBtn.click();
    await flushMicrotasks();
    assert.equal(env.flashes.at(-1), 'Pick two sessions to compare.');

    // Picking different ids renders compare result + overlay zoom
    dom.pickA.value = 's1';
    dom.pickB.value = 's2';
    dom.compareRunBtn.click();
    await flushMicrotasks();
    assert.match(dom.bodyEl.innerHTML, /Session comparison/);
    assert.match(dom.bodyEl.innerHTML, /Energy/);
    assert.match(dom.bodyEl.innerHTML, /Suggested tweaks/);
    // the value labels of a small chart do not sit on top of each other
    const labelYs = [];
    dom.cmpCanvases[0]._h = 64; // the height of .gs-cmp-canvas
    const smallCtx = dom.cmpCanvases[0].getContext();
    smallCtx.fillText = (_text, x, y) => { if (smallCtx.textBaseline === 'middle') labelYs.push(y); };
    env.tick();
    assert.ok(labelYs.length >= 3);
    labelYs.slice(1).forEach((y, i) => assert.ok(labelYs[i] - y >= 16, `labels ${labelYs[i] - y} px apart`));
    dom.cmpMinis[0].click();
    dom.cmpRows[0].click();
    dom.zoomClose.click();

    // Alternate verdict branches (worse / equal / hotter)
    compareRes = {
      ...sampleCompare,
      verdict: 'worse',
      headline_diff_percent: 12,
      diffs: {
        ...sampleCompare.diffs,
        cpu_temp: { a_avg: 70, b_avg: 80, diff_percent: 14 },
        cpu_watts: { a_avg: 30, b_avg: 40, diff_percent: 33 },
        fan_cpu_rpm: { a_avg: 3000, b_avg: 3600, diff_percent: 20 },
      },
      a: { game: { name: 'A' }, energy_wh: { total: 40 } },
      b: { game: { name: 'B' }, energy_wh: { total: 50 } },
    };
    dom.backBtn.click();
    await flushMicrotasks();
    dom.rowMap.s2.cmp.click();
    await flushMicrotasks();
    assert.match(dom.bodyEl.innerHTML, /12% hotter/);

    // Missing baseline error branch
    baselineId = null;
    dom.backBtn.click();
    await flushMicrotasks();
    dom.rowMap.s2.cmp.click();
    await flushMicrotasks();
    assert.equal(env.flashes.at(-1), 'No saved sessions yet.');

    // Open saved session & delete session
    dom.rowMap.s1.open.click();
    await flushMicrotasks();
    assert.ok(calls.get.includes('s1'));
    dom.backBtn.click();
    await flushMicrotasks();
    dom.rowMap.s2.del.click();
    await flushMicrotasks();
    assert.deepEqual(calls.del, ['s2']);

    // beforeunload cleanup
    env.window.dispatchEvent({ type: 'beforeunload' });
  });

  it('handles empty samples, missing energy, and flat chart mode', async () => {
    const emptySess = { id: 'e1', baseline: false, started_at: null, game: null, samples: [], summary: { _duration_s: 0 } };
    const env = createPanelEnv({
      lang: 'en',
      flatChart: true,
      rog: {
        async gameSessionStart() { throw new Error('offline'); },
        async gameSessionList() { return { ok: true, sessions: [emptySess] }; },
        async gameSessionGet() { return { ok: true, session: emptySess }; },
      },
    });
    const dom = setupGsDom(env);
    const openE1 = makeEl(env.document, 'button');
    const rowE1 = makeEl(env.document, 'div');
    withQueryMap(rowE1, { '.gs-row-open': openE1 });
    withQueryMap(dom.listEl, { '[data-sid="e1"]': rowE1 });
    env.load('game-session.js');
    env.window.RogGameSession.init();
    dom.controls.children[0].click();
    await flushMicrotasks();
    // Start throws -> generic error flash
    dom.startBtn.click();
    await flushMicrotasks();
    assert.equal(env.flashes.at(-1), 'Could not complete the game session operation.');

    openE1.click();
    await flushMicrotasks();
    assert.match(dom.bodyEl.innerHTML, /no recorded samples/i);
    assert.match(dom.costEl.innerHTML, /Not enough power data/i);
  });
});

/* ============================================================================
   bench-detail.js
   ============================================================================ */
describe('bench-detail.js', () => {
  const cpuItem = {
    kind: 'cpu',
    schema: 2,
    when: '2026-12-01 12:00',
    started_at: '2026-12-01T12:00:00Z',
    tool: 'internal',
    seconds: 30,
    warmup_seconds: 5,
    summary: {
      cpu_temp_max: 92.4,
      cpu_package_max: 95.1,
      cpu_watts_max: 58.2,
      throttle_events: 12,
      throttle_ms: 450,
      cap_respected: false,
      fan_rpm_max: { cpu_fan: 4200, gpu_fan: 4100 },
    },
    warnings: [{ code: 'start_hot', rep: 2, cpu_temp: 86.5, limit: 80 }],
    throughput: { score_ips: 2500000, per_thread_ips: 156250, unit: 'iter/s', cv_pct: 1.4 },
    verdict: {
      verdict: 'throttling',
      severity: 'crit',
      reasons: [
        { code: 'temp_at_limit', sensor: 'cpu', value: 95.1, margin: 0.9, limit: 96 },
        { code: 'throughput_drop', value: 11.2, limit: 8 },
        { code: 'throttle_time', value: 450, share: 1.5, limit: 1 },
        { code: 'clock_low', value: 3.12, max: 4.8, ratio: 65, limit: 70 },
        { code: 'fan_cap_exceeded', fan: 'cpu_fan', value: 4200, limit: 4000 },
      ],
    },
    cpu_split: {
      seconds: 5,
      warmup_seconds: 2,
      elapsed_s: 18.4,
      kinds: ['int', 'fp', 'bulk', 'avx'],
      avx: { measured: true, compiler: 'gcc' },
      groups: [
        { name: 'P', pinned: true, threads: 8, cpus: '0-7', results: { int: { per_thread: 1.5e6, unit: 'iter/s' }, fp: { per_thread: 2.3e6, unit: 'iter/s' }, bulk: { per_thread: 400, unit: 'MB/s' }, avx: { per_thread: 42.5, unit: 'GFLOP/s' } } },
        { name: 'E', pinned: false, threads: 4, cpus: '8-11', results: { int: { per_thread: 900, unit: 'iter/s' }, avx: { per_thread: null, unit: 'GFLOP/s' } } },
      ],
    },
    stats: {
      aggregate: {
        cpu_temp: { n: 25, mean: 88, min: 70, p50: 89, p95: 92, p99: 92.4, max: 92.4, stdev: 4.1 },
        cpu_freq_ghz: { n: 25, mean: 3.92, min: 3.1, p50: 3.95, p95: 4.3, p99: 4.5, max: 4.6, stdev: 0.3 },
      },
      cv_across_reps_pct: { cpu_temp: 2.1 },
    },
    conditions: {
      app_version: '1.2.3', schema: 2, cpu_model: 'i9-14900HX', gpu_name: 'RTX 4070', gpu_driver: '570.86',
      kernel: '6.12', power_source: 'ac', asus_profile: 'Performance', ppd_profile: 'performance',
      epp: 'performance', governor: 'powersave', fan_caps: { cpu_fan: 4000 },
      guardian: { mode: 'active', thermal_state: 'ok' }, ambient_start: { cpu_temp: 55, gpu_temp: 48 },
      threads: 16, seconds: 30, warmup_seconds: 5, repetitions: 2,
    },
    samples: [
      { t: 0, rep: 1, warmup: false, cpu_temp: 70, cpu_package: 72, cpu_watts: 35, fans: { cpu_fan: 3000 } },
      { t: 10, rep: 1, warmup: false, cpu_temp: 85, cpu_package: 88, cpu_watts: 50, fans: { cpu_fan: 3800 } },
      { t: 20, rep: 1, warmup: false, cpu_temp: 92.4, cpu_package: 95.1, cpu_watts: 58.2, fans: { cpu_fan: 4200 } },
    ],
  };

  function setupBenchDom(env) {
    const bodyEl = makeEl(env.document, 'div');
    const titleEl = makeEl(env.document, 'h3');
    const subEl = makeEl(env.document, 'p');
    const tipEl = makeEl(env.document, 'div');
    const closeBtn = makeEl(env.document, 'button');
    const exportBtn = makeEl(env.document, 'button');
    const modalEl = makeEl(env.document, 'div');
    withQueryMap(modalEl, {
      '#benchd-title': titleEl,
      '#benchd-sub': subEl,
      '#benchd-body': bodyEl,
      '#benchd-tip': tipEl,
      '#benchd-close': closeBtn,
      '#benchd-export': exportBtn,
    });
    const origCreate = env.document.createElement.bind(env.document);
    env.document.createElement = (tag) => (tag === 'div' ? modalEl : origCreate(tag));
    return { modalEl, bodyEl, titleEl, subEl, tipEl, closeBtn, exportBtn };
  }

  it('renders full CPU benchmark with verdict, split, stats, conditions, charts & hover', () => {
    const env = createPanelEnv({ lang: 'en' });
    const dom = setupBenchDom(env);
    env.load('bench-detail.js');

    const api = env.window.RogBenchDetail;
    api.open(cpuItem);
    assert.equal(dom.modalEl.classList.contains('hidden'), false);
    assert.match(dom.titleEl.textContent, /CPU · 30 s/);
    assert.match(dom.bodyEl.innerHTML, /THROTTLING/);
    assert.match(dom.bodyEl.innerHTML, /CPU by operation type/);
    assert.match(dom.bodyEl.innerHTML, /AVX measured with native code/);
    assert.match(dom.bodyEl.innerHTML, /i9-14900HX/);
    assert.match(dom.bodyEl.innerHTML, /cpu_fan: 4200 RPM/);
    assert.match(dom.bodyEl.innerHTML, /Hot start in repetition 2/);

    // Tick requestAnimationFrame to draw charts and wire hover
    env.tick();
    const c0 = env.el('benchd-chart-0');
    c0.dispatchEvent({ type: 'mousemove', clientX: 60 });
    assert.equal(dom.tipEl.classList.contains('hidden'), false);
    c0.dispatchEvent({ type: 'mousemove', clientX: 2 }); // outside plot
    assert.equal(dom.tipEl.classList.contains('hidden'), true);
    c0.dispatchEvent({ type: 'mouseleave' });
    env.window.dispatchEvent({ type: 'resize' });

    // Close via Escape
    env.window.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(dom.modalEl.classList.contains('hidden'), true);

    // Reopen and close via button / overlay
    api.open(cpuItem);
    dom.closeBtn.click();
    assert.equal(dom.modalEl.classList.contains('hidden'), true);
    api.open(cpuItem);
    dom.modalEl.dispatchEvent({ type: 'click', target: dom.modalEl });
    assert.equal(dom.modalEl.classList.contains('hidden'), true);
  });

  it('renders GPU benchmark with pathtrace & handles empty/legacy items', () => {
    const env = createPanelEnv({ lang: 'en' });
    const dom = setupBenchDom(env);
    env.load('bench-detail.js');
    const api = env.window.RogBenchDetail;

    const gpuItem = {
      kind: 'gpu',
      tool: 'vulkan',
      seconds: 20,
      pathtrace: { used: true, device: 'RTX 4070', triangles: 12000, bvh_nodes: 24000, width: 1280, height: 720, bounces: 4 },
      throughput: { score_ips: 4.5e6, unit: 'paths/s' },
      summary: { gpu_temp_max: 79, gpu_watts_max: 115, gpu_util_max: 99, throttle_events: 0, throttle_ms: 0, cap_respected: true },
      verdict: { verdict: 'headroom', reasons: [{ code: 'temp_margin', sensor: 'gpu', value: 78, margin: 12, limit: 90, need: 10 }] },
      samples: [{ t: 0, gpu_temp: 60, gpu_watts: 80, gpu_util: 90 }, { t: 10, gpu_temp: 79, gpu_watts: 115, gpu_util: 99 }],
    };
    api.open(gpuItem);
    env.tick();
    assert.match(dom.titleEl.textContent, /GPU · 20 s/);
    assert.match(dom.bodyEl.innerHTML, /Vulkan path tracing: RTX 4070/);
    assert.match(dom.bodyEl.innerHTML, /HEADROOM/);
    assert.match(dom.bodyEl.innerHTML, /No thermal throttling/);
    assert.match(dom.bodyEl.innerHTML, /Fan RPM cap respected/);

    // Pathtrace off + empty/legacy item (no samples, no conditions, no verdict)
    assert.match(api.pathtraceText({ used: false, reason: 'no vulkan' }), /No Vulkan path tracing/);
    assert.equal(api.pathtraceText(null), '');
    api.open({ kind: 'cpu', samples: [] });
    assert.match(dom.bodyEl.innerHTML, /did not save a second-by-second time series/);
    assert.match(dom.bodyEl.innerHTML, /predates schema 2/);

    // Helper coverage
    assert.equal(api.fmtNum(null), '--');
    assert.equal(api.fmtNum(3.140, 2), '3.14');
    assert.equal(api.fmtNum(10), '10');
    assert.equal(api.fmtRate(null, 'GFLOP/s'), '--');
    assert.equal(api.fmtRate(25, 'GFLOP/s'), '25 GFLOP/s');
    assert.equal(api.fmtRate(2e6, 'paths/s'), '2 M paths/s');
    assert.equal(api.fmtRate(2e6, 'iter/s'), '2 M iter/s');
    assert.match(api.verdictBlock({ verdict: { verdict: 'unknown' } }), /NO VERDICT/);
    assert.match(api.splitBlock({ cpu_split: { groups: [{ name: 'P', pinned: true, results: {} }], kinds: ['int'], avx: { reason: 'no_compiler' } } }), /C compiler/);
  });

  it('draws a missing reading as a dash and gives the two temperatures different colours', () => {
    // the shipped dark and light themes give both accents the same colour
    const env = createPanelEnv({ lang: 'en', cssVars: { '--accent': '#1c71d8', '--accent2': '#1c71d8' } });
    const dom = setupBenchDom(env);
    env.load('bench-detail.js');
    env.window.RogBenchDetail.open({ ...cpuItem,
      summary: { ...cpuItem.summary, cpu_watts_max: null },
      conditions: { ppd_profile: 'performance', ambient_start: { cpu_temp: 48 } },
      samples: cpuItem.samples.map((s) => ({ ...s, cpu_watts: null })) });
    assert.doesNotMatch(dom.bodyEl.innerHTML, /--/);
    assert.match(dom.bodyEl.innerHTML, /— \/ performance/);
    const colours = [...dom.bodyEl.innerHTML.matchAll(/<i style="background:([^"]+)">/g)].map((m) => m[1]);
    assert.notEqual(colours[0], colours[1]);

    const drawn = [];
    const power = env.el('benchd-chart-1');
    const ctx = power.getContext();
    ctx.fillText = (text) => drawn.push(text);
    power.getContext = () => ctx;
    env.tick();
    assert.deepEqual(drawn, ['—']);
  });

  it('builds valid JSON/CSV export and handles exportItem outcomes', async () => {
    let exportRes = { ok: true, path: '/tmp/b.json', csvPath: '/tmp/b.csv' };
    const env = createPanelEnv({
      lang: 'en',
      rog: { exportBenchmark: async () => exportRes },
    });
    const dom = setupBenchDom(env);
    env.load('bench-detail.js');
    const api = env.window.RogBenchDetail;

    const exp = api.buildExport({
      ...cpuItem,
      conditions: { ...cpuItem.conditions, note: 'a, "b"\nc' },
    });
    assert.equal(exp.kind, 'cpu');
    const parsed = JSON.parse(exp.text);
    assert.equal(parsed.export_schema, 'rog-monitor-benchmark-export/1');
    assert.match(exp.csv, /^# rog-monitor-benchmark-export\/1/m);
    assert.match(exp.csv, /fan_cpu_fan/);

    // export button wired to exportItem(current)
    api.open(cpuItem);
    dom.exportBtn.click();
    await flushMicrotasks();
    assert.match(env.toasts.at(-1), /\/tmp\/b\.csv/);

    exportRes = { ok: true, path: '/tmp/b.json' };
    await api.exportItem(cpuItem);
    assert.match(env.toasts.at(-1), /bench\.exported/);

    exportRes = { ok: false, err: 'EACCES' };
    await api.exportItem(cpuItem);
    assert.match(env.toasts.at(-1), /bench\.export_failed/);
  });
});

/* ============================================================================
   diagnostics.js
   ============================================================================ */
describe('diagnostics.js', () => {
  it('renders info cards, runs keyboard/sound/display tests, handles Escape & missing audio', () => {
    const audioOps = [];
    class FakeAudioCtx {
      constructor() { this.state = 'suspended'; this.currentTime = 0; this.destination = {}; }
      resume() { audioOps.push('resume'); this.state = 'running'; }
      createOscillator() {
        return {
          type: '', frequency: { value: 0 },
          connect() {},
          start(t) { audioOps.push(`start:${t}`); },
          stop(t) { audioOps.push(`stop:${t}`); },
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {},
        };
      }
      createStereoPanner() {
        const p = { pan: { set value(v) { audioOps.push(`pan:${v}`); }, get value() { return 0; } }, connect() {} };
        return p;
      }
    }

    const env = createPanelEnv({ lang: 'en' });
    env.window.AudioContext = FakeAudioCtx;
    const modal = env.el('diag-modal');
    modal.classList.add('hidden');
    const grid = env.el('diag-info-grid');
    const kbWrap = env.el('diag-kb-wrap');
    const kbExitHint = env.el('diag-kb-exit-hint');
    const counterSpan = makeEl(env.document, 'span');
    const keyQ = makeEl(env.document, 'span', { className: 'diag-key' });
    const overlay = env.el('diag-display-overlay');
    overlay.classList.add('hidden');
    const displayGrid = makeEl(env.document, 'div', { className: 'diag-display-grid-pattern' });
    let gridCreated = false;
    let createdDisplayGrid = null;
    overlay.querySelector = (sel) => (sel === '.diag-display-grid-pattern' && gridCreated ? createdDisplayGrid : null);
    const origCreate = env.document.createElement.bind(env.document);
    const origInsert = overlay.insertBefore.bind(overlay);
    overlay.insertBefore = (c) => { gridCreated = true; createdDisplayGrid = c; return origInsert(c); };
    env.document.createElement = (tag) => origCreate(tag);

    const origDocQ = env.document.querySelector.bind(env.document);
    const origDocQA = env.document.querySelectorAll.bind(env.document);
    env.document.querySelector = (sel) => {
      if (sel === '.diag-kb-counter span') return counterSpan;
      if (sel === '.diag-key[data-kcode="KeyQ"]') return keyQ;
      return origDocQ(sel);
    };
    env.document.querySelectorAll = (sel) => (sel === '.diag-key.pressed' ? [keyQ] : origDocQA(sel));

    env.load('diagnostics.js');

    // diagUpdateInfo is a no-op while modal is hidden
    env.window.diagUpdateInfo({ cpu: { model: 'Hidden' } });
    assert.equal(grid.innerHTML, '');

    // Open modal -> waiting backend when no stats
    env.window.openDiag();
    assert.equal(modal.classList.contains('hidden'), false);
    env.window.diagUpdateInfo(null);
    assert.match(grid.innerHTML, /Waiting for the readings/);

    // Sparse stats -> a dash in each missing value, with no unit after it
    env.window.diagUpdateInfo({});
    assert.match(grid.innerHTML, /v25-kv-val">—</);
    assert.doesNotMatch(grid.innerHTML, /no data|GHz/);

    // No live sample yet, only the one of the demo data -> its values
    env.run("globalThis.v25LastSnapshot = { cpu: { model: 'Demo CPU' } }");
    env.window.openDiag();
    assert.match(grid.innerHTML, /Demo CPU/);

    // Full stats (battery on AC + charge limit, fans, long board name)
    env.window.diagUpdateInfo({
      cpu: { model: 'Intel Core i9-14900HX Extreme Edition', avg: 61.5, package: 64, freq_ghz: 4.12 },
      gpu: { mode: 'Hybrid', active: { name: 'RTX 4070', temp: 55.2, util: 42 } },
      battery: { capacity: 80, on_ac: true, charge_limit: 80 },
      fans: [{ label: 'cpu_fan', rpm: 2400 }, { label: 'gpu_fan', rpm: 2300 }],
      sys: { dmi: { board_vendor: 'ASUSTeK', board_name: 'G614JIR', bios_version: '320', product_name: 'ROG Strix' } },
    });
    assert.match(grid.innerHTML, /Intel Core i9-14900HX/);
    assert.match(grid.innerHTML, /80%/);
    assert.match(grid.innerHTML, /cpu_fan: 2400 RPM/);
    assert.match(grid.innerHTML, /ASUSTeK/);

    // Keyboard test: activate, press KeyQ, Shift+Esc exit, reset
    env.run('_activateKb()');
    assert.equal(kbWrap.classList.contains('kb-on'), true);
    assert.equal(kbExitHint.style.display, '');
    env.document.dispatchEvent({ type: 'keydown', code: 'KeyQ', key: 'q', shiftKey: false });
    assert.equal(keyQ.classList.contains('pressed'), true);
    assert.match(counterSpan.textContent, /1/);
    env.document.dispatchEvent({ type: 'keyup', code: 'KeyQ', key: 'q' });
    assert.equal(keyQ.classList.contains('pressed'), false);
    // Plain Escape stays inside kb test
    env.document.dispatchEvent({ type: 'keydown', code: 'Escape', key: 'Escape', shiftKey: false });
    assert.equal(modal.classList.contains('hidden'), false);
    // Shift+Escape exits kb test (and on document-targeted dispatch also fires the Escape listener)
    env.document.dispatchEvent({ type: 'keydown', code: 'Escape', key: 'Escape', shiftKey: true });
    assert.equal(kbWrap.classList.contains('kb-on'), false);
    env.run('_resetKbTest()');
    assert.match(counterSpan.textContent, /0/);
    env.window.openDiag();

    // Sound test: L / R / Both
    env.run('_playTone(-1)');
    env.run('_playTone(1)');
    env.run('_playTone(0)');
    assert.ok(audioOps.includes('resume'));
    assert.ok(audioOps.includes('pan:-1'));
    assert.ok(audioOps.includes('pan:1'));
    assert.ok(audioOps.includes('pan:0'));

    // Display test: cycle through all 7 colors including gradient, then wrap & close with Escape
    env.run('_startDisplayTest()');
    assert.equal(overlay.classList.contains('hidden'), false);
    assert.equal(overlay.style.background, '#000000');
    for (let i = 0; i < 6; i++) env.run('_advanceDisplayColor()');
    assert.equal(createdDisplayGrid.style.display, 'block');
    env.run('_advanceDisplayColor()'); // wraps back to #000000
    assert.equal(createdDisplayGrid.style.display, 'none');
    // Escape closes display overlay without closing modal
    env.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(overlay.classList.contains('hidden'), true);
    assert.equal(modal.classList.contains('hidden'), false);

    // Language change while open updates counter
    env.window.i18n.set('fr');
    assert.match(counterSpan.textContent, /0/);

    // Escape closes modal when overlay and kb test are inactive
    env.document.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(modal.classList.contains('hidden'), true);
  });

  it('survives AudioContext failure and defers init when DOM is loading', () => {
    const env = createPanelEnv({ lang: 'en' });
    env.document.readyState = 'loading';
    env.window.AudioContext = function () { throw new Error('no audio'); };
    env.load('diagnostics.js');
    assert.doesNotThrow(() => env.run('_playTone(0)'));
    env.document.dispatchEvent({ type: 'DOMContentLoaded' });
    assert.equal(typeof env.window.diagUpdateInfo, 'function');
  });
});

/* ============================================================================
   wizard.js
   ============================================================================ */
describe('wizard.js', () => {
  function setupWizardDom(env) {
    const modal = env.el('wizard-modal');
    modal.classList.add('hidden');
    const body = makeEl(env.document, 'div');
    const counter = makeEl(env.document, 'span');
    const pips = Array.from({ length: 6 }, () => makeEl(env.document, 'span'));
    const steps = Array.from({ length: 6 }, () => makeEl(env.document, 'div'));
    const langBtnEs = makeEl(env.document, 'button', { dataset: { lang: 'es' } });
    const btnPrev = env.el('wiz-prev');
    const btnNext = env.el('wiz-next');
    const btnSkip = env.el('wiz-skip');
    const btnReplay = env.el('wizard-btn');

    withQueryMap(body, {}, { '.wizard-step': steps, '.wiz-lang-btn': [langBtnEs] });
    const origDocQ = env.document.querySelector.bind(env.document);
    const origDocQA = env.document.querySelectorAll.bind(env.document);
    env.document.querySelector = (sel) => {
      if (sel === '.wizard-body') return body;
      if (sel === '.wizard-step-count') return counter;
      return origDocQ(sel);
    };
    env.document.querySelectorAll = (sel) => (sel === '.wizard-step-pip' ? pips : origDocQA(sel));

    return { modal, body, counter, pips, steps, langBtnEs, btnPrev, btnNext, btnSkip, btnReplay };
  }

  it('auto-opens on first run, navigates lang/next/back/fans/finish, sets wizardDone, and replays', () => {
    const env = createPanelEnv({ lang: 'en' });
    const dom = setupWizardDom(env);
    env.load('wizard.js');

    // Clean localStorage schedules first-run auto-open
    assert.equal(env.pendingTimers(), 1);
    assert.equal(dom.modal.classList.contains('hidden'), true);
    env.tick();
    assert.equal(dom.modal.classList.contains('hidden'), false);
    assert.equal(dom.counter.textContent, '1 / 6');
    assert.equal(dom.btnPrev.style.display, 'none');
    assert.equal(dom.pips[0].classList.contains('active'), true);

    // Step 0 language click switches language & re-renders
    dom.langBtnEs.click();
    assert.equal(env.window.i18n.get(), 'es');

    // Navigate forward through steps 1..5
    dom.btnNext.click();
    assert.equal(dom.counter.textContent, '2 / 6');
    dom.btnNext.click();
    assert.equal(dom.counter.textContent, '3 / 6');
    assert.match(dom.steps[2].innerHTML, /wizard\.step2_loading/);

    // Push stats with fans while on step 2 -> live re-render shows fan list
    env.pushStats({ fans: [{ label: 'cpu_fan', rpm: 2800 }, { label: 'gpu_fan', rpm: 0 }] });
    assert.match(dom.steps[2].innerHTML, /CPU/);
    assert.match(dom.steps[2].innerHTML, /GPU/);

    // Back button works
    dom.btnPrev.click();
    assert.equal(dom.counter.textContent, '2 / 6');
    dom.btnNext.click();
    dom.btnNext.click();
    dom.btnNext.click();
    dom.btnNext.click();
    assert.equal(dom.counter.textContent, '6 / 6');
    assert.equal(dom.btnNext.classList.contains('primary'), true);

    // Language change while open re-renders
    env.window.i18n.set('en');
    assert.equal(dom.counter.textContent, '6 / 6');

    // Finish on last step persists wizardDone and closes modal
    dom.btnNext.click();
    assert.equal(env.localStorage.getItem('wizardDone'), '1');
    assert.equal(dom.modal.classList.contains('hidden'), true);

    // Replay reopens at step 0
    dom.btnReplay.click();
    assert.equal(dom.modal.classList.contains('hidden'), false);
    assert.equal(dom.counter.textContent, '1 / 6');

    // Skip closes and keeps wizardDone set
    dom.btnSkip.click();
    assert.equal(dom.modal.classList.contains('hidden'), true);

    // Overlay click closes
    dom.btnReplay.click();
    dom.modal.dispatchEvent({ type: 'click', target: dom.modal });
    assert.equal(dom.modal.classList.contains('hidden'), true);
  });

  it('skips auto-open when wizardDone is already set', () => {
    const env = createPanelEnv({ lang: 'en', localStorage: { wizardDone: '1' } });
    const dom = setupWizardDom(env);
    env.load('wizard.js');
    assert.equal(env.pendingTimers(), 0);
    assert.equal(dom.modal.classList.contains('hidden'), true);
    dom.btnReplay.click();
    assert.equal(dom.modal.classList.contains('hidden'), false);
  });
});
