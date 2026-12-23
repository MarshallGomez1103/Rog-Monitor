'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'history-longterm.js');
const M = require(file);
const U = require('../renderer/ui-utils.js');

const T = (key, vars) => key + (vars ? JSON.stringify(vars) : '');
const METRICS = ['cpu_temp', 'gpu_temp', 'cpu_usage', 'gpu_util', 'ram_used', 'cpu_power', 'gpu_power', 'fan_rpm'];

function result(extra = {}) {
  const series = {}, stats = {};
  for (const m of METRICS) {
    series[m + '_avg'] = [null, 40, 41.5];
    series[m + '_max'] = [null, 50, 52];
    stats[m] = { min: 40, avg: 40.8, max: 52 };
  }
  series.gpu_temp_avg = [null, null, null];
  stats.gpu_temp = { min: null, avg: null, max: null };
  return { ok: true, range: '24h', bucket_s: 300, t: [0, 300, 600], series, stats, rows: 12,
    enabled: true, retention_days: 30, ...extra };
}

test('valid ranges and number format (integer rpm, one decimal otherwise, gap --)', () => {
  assert.deepEqual(M.RANGES, ['24h', '7d', '30d']);
  assert.equal(M.validRange('7d'), '7d');
  for (const bad of ['1y', '', null, undefined, '__proto__']) assert.equal(M.validRange(bad), '24h');
  assert.equal(M.fmt(2045.6, 'rpm'), '2046');
  assert.equal(M.fmt(61.25, '°C'), '61.3');
  assert.equal(M.fmt(null, '%'), '--');
  assert.equal(M.fmt(NaN, 'W'), '--');
});

test('agoText uses the bucket width: now, hours/minutes and days/hours', () => {
  assert.equal(M.agoText(0, 300, T), 'chart.now');
  assert.equal(M.agoText(13, 300, T), 'lt.ago_hm{"h":1,"m":5}');
  assert.equal(M.agoText(3, 3600 * 9, T), 'lt.ago_dh{"d":1,"h":3}');
});

test('viewModel: one chart per metric, gaps as null, no trimming and axis by range', () => {
  const view = M.viewModel(result(), '7d', T);
  assert.equal(view.ok, true);
  assert.equal(view.range, '7d');
  assert.equal(view.rows, 12);
  assert.equal(view.empty, false);
  assert.equal(view.charts.length, METRICS.length);
  assert.deepEqual(view.charts.map((c) => c.metric), METRICS);
  const cpu = view.charts[0];
  assert.deepEqual(cpu.values, [null, 40, 41.5]);
  assert.equal(cpu.opts.keepAll, true);
  assert.equal(cpu.opts.axisLeft, 'lt.axis_7d');
  assert.equal(cpu.opts.stepS, 300);
  assert.equal(cpu.opts.unit, '°C');
  assert.match(cpu.statsText, /lt\.stats.*"max":"52\.0"/);
  const gpu = view.charts[1];
  assert.equal(gpu.hasData, false);
  assert.equal(gpu.statsText, 'lt.no_data');
  const fan = view.charts.find((c) => c.metric === 'fan_rpm');
  assert.match(fan.statsText, /"max":"52"/);
  // the catalogue options are not mutated between calls
  assert.equal(M.CHARTS[0][2].keepAll, undefined);
});

test('viewModel: error, empty, disabled and non-finite values', () => {
  assert.deepEqual(M.viewModel({ ok: false, err: 'boom' }, '24h', T), { ok: false, error: 'boom', charts: [], disks: [], rows: 0 });
  assert.equal(M.viewModel(null, '24h', T).ok, false);
  assert.equal(M.viewModel({ ok: false }, '24h', T).error, '?');
  const empty = M.viewModel({ ok: true }, 'nope', T);
  assert.equal(empty.empty, true);
  assert.equal(empty.range, '24h');
  assert.equal(empty.step, 60);
  assert.equal(empty.retention, 30);
  assert.ok(empty.charts.every((c) => !c.hasData && c.values.length === 0));
  const odd = result({ enabled: false, retention_days: 90 });
  odd.series.cpu_temp_avg = [Infinity, 'x', 3];
  const view = M.viewModel(odd, '30d', T);
  assert.equal(view.enabled, false);
  assert.equal(view.retention, 90);
  assert.deepEqual(view.charts[0].values, [null, null, 3]);
});

test('retentionOptions adds a configured value outside the list, sorted', () => {
  assert.deepEqual(M.retentionOptions(30), [7, 30, 90, 365]);
  assert.deepEqual(M.retentionOptions(45), [7, 30, 45, 90, 365]);
  assert.deepEqual(M.retentionOptions(undefined), [7, 30, 90, 365]);
});

test('every lt.* key used exists in i18n.js with 8 languages', () => {
  const src = fs.readFileSync(file, 'utf8');
  const keys = new Set([...src.matchAll(/'(lt\.[a-z0-9_]+)'/g)].map((m) => m[1]).filter((k) => !k.endsWith('_')));
  for (const r of M.RANGES) { keys.add('lt.range_' + r); keys.add('lt.axis_' + r); }
  const i18n = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'i18n.js'), 'utf8');
  for (const key of keys) {
    const line = i18n.split('\n').find((l) => l.trim().startsWith(`'${key}':`));
    assert.ok(line, key);
    for (const lang of ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) assert.match(line, new RegExp(`\\b${lang}: `), key + '.' + lang);
  }
});

/* ---------------------------------------------------------------- controller with a fake DOM */

function browser({ query, exportRes, saveRes } = {}) {
  const nodes = new Map(), docListeners = {}, winListeners = {}, changes = [], drawn = [], wired = [];
  function node(key) {
    if (nodes.has(key)) return nodes.get(key);
    const classes = new Set(), callbacks = {}, attrs = {}, children = new Map();
    const n = {
      key, dataset: {}, textContent: '', innerHTML: '', disabled: false, checked: false, value: '', isConnected: true,
      classList: { add: (v) => classes.add(v), remove: (v) => classes.delete(v), contains: (v) => classes.has(v) },
      setAttribute: (k, v) => { attrs[k] = v; }, getAttribute: (k) => attrs[k],
      appendChild() {}, focus() { doc.activeElement = n; },
      addEventListener: (k, fn) => { (callbacks[k] ||= []).push(fn); },
      async dispatch(k, event = {}) { for (const fn of callbacks[k] || []) await fn({ target: n, ...event }); },
      querySelector(sel) {
        if (sel.startsWith('#')) return node(sel);
        if (!children.has(sel)) children.set(sel, node(key + ' ' + sel));
        return children.get(sel);
      },
      querySelectorAll(sel) {
        if (sel !== '[data-range]') return [];
        return ['24h', '7d', '30d'].map((r) => { const b = node('range-' + r); b.dataset.range = r; return b; });
      },
      closest(sel) { return sel === '[data-range]' && n.dataset.range ? n : null; },
    };
    Object.defineProperty(n, 'className', { set(value) { value.split(' ').forEach((v) => classes.add(v)); } });
    nodes.set(key, n);
    return n;
  }
  const trigger = node('trigger');
  const doc = {
    readyState: 'complete', activeElement: trigger, body: node('body'),
    documentElement: node('root'),
    createElement: () => node('modal'),
    getElementById: (id) => (id === 'hist-longterm' ? trigger : null),
    addEventListener: (k, fn) => { (docListeners[k] ||= []).push(fn); },
  };
  const calls = { query: [], export: [], save: [] };
  const window = {
    RogUiUtils: U, t: T,
    i18n: { onChange: (fn) => changes.push(fn) },
    addEventListener: (k, fn) => { (winListeners[k] ||= []).push(fn); },
    drawChart: (canvas, values, color, opts) => drawn.push({ canvas, values, color, opts }),
    wireChartHover: (id, unit) => wired.push([id, unit]),
    rog: {
      historyQuery: async (r) => { calls.query.push(r); if (query instanceof Error) throw query; return query ? query(r) : result({ range: r }); },
      historyExport: async (r) => { calls.export.push(r); if (exportRes instanceof Error) throw exportRes; return exportRes || { ok: true, path: '/tmp/x.csv', rows: 3 }; },
      saveSettings: async (p) => { calls.save.push(p); if (saveRes instanceof Error) throw saveRes; return saveRes || { ok: true }; },
    },
  };
  const getComputedStyle = () => ({ getPropertyValue: (name) => ' ' + name + ' ' });
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document: doc, getComputedStyle }, { filename: file });
  const flush = () => new Promise((r) => setImmediate(r));
  return { window, doc, node, trigger, calls, drawn, wired, changes, winListeners, flush,
    modal: () => node('modal'), get: (id) => node('#' + id),
    async key(k) { for (const fn of docListeners.keydown || []) await fn({ key: k }); } };
}

test('controller: the button opens, queries 24 h, draws 8 charts with the theme colour and wires the hover', async () => {
  const b = browser();
  await b.trigger.dispatch('click');
  await b.flush();
  assert.deepEqual(b.calls.query, ['24h']);
  assert.equal(b.modal().classList.contains('hidden'), false);
  assert.equal(b.doc.activeElement, b.get('lt-close'));
  assert.equal(b.wired.length, 8);
  assert.equal(b.drawn.length, 8);
  assert.equal(b.drawn[0].color, '--cold');
  assert.equal(b.drawn[0].opts.keepAll, true);
  assert.equal(b.drawn[0].opts.agoFn(12), 'lt.ago_hm{"h":1,"m":0}');
  assert.match(b.get('lt-sub').textContent, /lt\.sub.*12/);
  assert.equal(b.get('lt-status').textContent, '');
  assert.equal(b.get('lt-enabled').checked, true);
  assert.match(b.get('lt-retention').innerHTML, /value="30" selected/);
  assert.equal(b.node('range-24h').getAttribute('aria-pressed'), 'true');
});

test('controller: changing the range queries again; language change and resize repaint without querying', async () => {
  const b = browser();
  b.window.RogLongHistory.open(b.trigger);
  await b.flush();
  await b.get('lt-range').dispatch('click', { target: b.node('range-30d') });
  await b.flush();
  assert.deepEqual(b.calls.query, ['24h', '30d']);
  assert.equal(b.node('range-30d').getAttribute('aria-pressed'), 'true');
  assert.equal(b.drawn.at(-1).opts.axisLeft, 'lt.axis_30d');
  await b.get('lt-range').dispatch('click', { target: b.node('nothing') });
  const before = b.drawn.length;
  b.changes.forEach((fn) => fn('ja'));
  b.winListeners.resize.forEach((fn) => fn());
  assert.equal(b.drawn.length, before + 16);
  assert.equal(b.calls.query.length, 2);
});

test('controller: empty, disabled and read error are shown in the status', async () => {
  let b = browser({ query: () => result({ rows: 0 }) });
  b.window.RogLongHistory.open(); await b.flush();
  assert.equal(b.get('lt-status').textContent, 'lt.empty');
  b = browser({ query: () => result({ enabled: false }) });
  b.window.RogLongHistory.open(); await b.flush();
  assert.equal(b.get('lt-status').textContent, 'lt.disabled_note');
  b = browser({ query: new Error('ipc down') });
  b.window.RogLongHistory.open(); await b.flush();
  assert.match(b.get('lt-status').textContent, /lt\.load_failed.*ipc down/);
});

test('controller: a late answer after closing does not paint; Escape and the backdrop close and return focus', async () => {
  const b = browser();
  b.window.RogLongHistory.open(b.trigger);
  b.window.RogLongHistory.close();
  await b.flush();
  assert.equal(b.drawn.length, 0);
  b.window.RogLongHistory.open(b.trigger); await b.flush();
  await b.key('Escape');
  assert.equal(b.modal().classList.contains('hidden'), true);
  assert.equal(b.doc.activeElement, b.trigger);
  b.window.RogLongHistory.open(b.trigger); await b.flush();
  await b.modal().dispatch('click', { target: b.modal() });
  assert.equal(b.modal().classList.contains('hidden'), true);
  await b.key('Escape');  // closed: does nothing
  b.window.RogLongHistory.close();
});

test('controller: opened from a menu option, the focus returns to the button of that menu', async () => {
  const b = browser();
  const option = b.node('option'), menuButton = b.node('menu-button');
  option.closest = (sel) => (sel === '[role="menu"]' ? { id: 'more-menu' } : null);
  b.doc.querySelector = (sel) => (sel === '[aria-controls="more-menu"]' ? menuButton : null);
  b.doc.activeElement = option;
  b.window.RogLongHistory.open(); await b.flush();
  assert.ok(b.doc.activeElement === b.get('lt-close'));
  // The close button is the first thing in the card, so nothing has to move it while it has the focus.
  assert.match(b.modal().innerHTML, /^<div class="modal-card lt-card"><button [^>]*id="lt-close"/);
  await b.key('Escape');
  assert.ok(b.doc.activeElement === menuButton);
});

test('controller: CSV export shows path and rows; cancel shows no error; failures do', async () => {
  let b = browser();
  b.window.RogLongHistory.open(); await b.flush();
  await b.get('lt-export').dispatch('click');
  assert.deepEqual(b.calls.export, ['24h']);
  assert.match(b.get('lt-status').textContent, /lt\.exported.*x\.csv.*3/);
  assert.equal(b.get('lt-export').disabled, false);
  b = browser({ exportRes: { ok: false, cancelled: true } });
  b.window.RogLongHistory.open(); await b.flush();
  await b.get('lt-export').dispatch('click');
  assert.equal(b.get('lt-status').textContent, '');
  b = browser({ exportRes: { ok: false, err: 'disk full' } });
  b.window.RogLongHistory.open(); await b.flush();
  await b.get('lt-export').dispatch('click');
  assert.match(b.get('lt-status').textContent, /export_failed.*disk full/);
  b = browser({ exportRes: new Error('ipc') });
  b.window.RogLongHistory.open(); await b.flush();
  await b.get('lt-export').dispatch('click');
  assert.match(b.get('lt-status').textContent, /export_failed.*ipc/);
});

test('controller: the switch and the retention save history in settings; a failure is reported', async () => {
  let b = browser();
  b.window.RogLongHistory.open(); await b.flush();
  b.get('lt-enabled').checked = false;
  b.get('lt-retention').value = '90';
  await b.get('lt-enabled').dispatch('change');
  assert.equal(JSON.stringify(b.calls.save), JSON.stringify([{ history: { enabled: false, retention_days: 90 } }]));
  assert.equal(b.get('lt-status').textContent, 'lt.disabled_note');
  assert.match(b.get('lt-retention').innerHTML, /value="90" selected/);
  b = browser({ saveRes: { ok: false, err: 'ro' } });
  b.window.RogLongHistory.open(); await b.flush();
  await b.get('lt-retention').dispatch('change');
  assert.match(b.get('lt-status').textContent, /save_failed.*ro/);
  b = browser({ saveRes: new Error('x') });
  b.window.RogLongHistory.open(); await b.flush();
  await b.get('lt-retention').dispatch('change');
  assert.match(b.get('lt-status').textContent, /save_failed/);
});

test('per-disk temperature: one chart per valid disk, model in the label, bad names dropped', () => {
  const v = M.viewModel(result({ disks: [
    { disk: 'nvme0n1', model: ' Samsung 990 ', avg: [null, 41, 42.5], max: [null, 45, 47], stats: { min: 41, avg: 41.8, max: 47 } },
    { disk: 'sda', model: null, avg: [null, null, null], stats: {} },
    { disk: '../etc', avg: [1, 2, 3] },
    { disk: 'sdb', avg: 'junk' },
    null,
  ] }), '24h', T);
  assert.deepEqual(v.disks.map((d) => d.metric), ['disk-nvme0n1', 'disk-sda', 'disk-sdb']);
  assert.equal(v.disks[0].label, 'lt.disk_temp{"name":"Samsung 990 (nvme0n1)"}');
  assert.equal(v.disks[1].label, 'lt.disk_temp{"name":"sda"}');
  assert.deepEqual(v.disks[0].values, [null, 41, 42.5]);
  assert.equal(v.disks[0].opts.unit, '°C');
  assert.equal(v.disks[0].statsText, 'lt.stats{"min":"41.0","avg":"41.8","max":"47.0"}');
  assert.equal(v.disks[1].hasData, false);
  assert.equal(v.disks[1].statsText, 'lt.no_data');
  assert.deepEqual(v.disks[2].values, []);
  assert.deepEqual(M.viewModel(result(), '24h', T).disks, []);
  assert.deepEqual(M.viewModel({ ok: false }, '24h', T).disks, []);
  const many = Array.from({ length: 20 }, (_, i) => ({ disk: 'sd' + i, avg: [] }));
  assert.equal(M.viewModel(result({ disks: many }), '24h', T).disks.length, 16);
});

test('controller: each disk gets its own temperature chart under its title', async () => {
  const b = browser({ query: (r) => result({ range: r, disks: [
    { disk: 'nvme0n1', model: 'NVMe A', avg: [null, 40, 41], stats: { min: 40, avg: 40.5, max: 43 } },
    { disk: 'sda', avg: [null, 30, null], stats: { min: 30, avg: 30, max: 31 } }] }) });
  b.window.RogLongHistory.open(b.trigger);
  await b.flush();
  assert.equal(b.drawn.length, 10);
  assert.equal(b.wired.length, 10);
  assert.deepEqual(b.wired.slice(8), [['lt-chart-disk-nvme0n1', '°C'], ['lt-chart-disk-sda', '°C']]);
  assert.match(b.get('lt-disks').innerHTML, /data-lt="disk-nvme0n1"[^]*data-lt="disk-sda"/);
  assert.equal(b.get('lt-disks-title').textContent, 'lt.disks_title');
  assert.equal(b.get('lt-disks-title').classList.contains('hidden'), false);
  assert.deepEqual(b.drawn[8].values, [null, 40, 41]);
  assert.equal(b.drawn[8].opts.unit, '°C');
  // a repaint with the same disks does not rebuild or re-wire them
  b.changes.forEach((fn) => fn('ja'));
  assert.equal(b.wired.length, 10);
  assert.equal(b.drawn.length, 20);
});
