'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'gpu-info.js');
const M = require(file);
const U = require('../renderer/ui-utils.js');
const metric = (value, unit = null, extra = {}) => ({ supported: true, value, unit, source: 'NVML', ts: 100, stale: false, ...extra });
const snapshot = (extra = {}) => ({ gpu: { active: { name: 'Fixture GPU' }, info: { state: 'active',
  driver: metric('610.0'), cuda: metric('13.0'), util_overall: metric(0, '%'), encoder: metric(12, '%'), decoder: metric(5, '%'),
  pcie_gen: metric(4), pcie_gen_max: metric(4), pcie_width: metric(8), pcie_width_max: metric(16),
  power_limit_w: metric(120, 'W'), vram_used_mib: metric(0, 'MiB'), vram_total_mib: metric(8192, 'MiB'),
  engine_3d: metric(0, '%', { supported: false, value: null }), engine_copy: metric(null, '%', { supported: false }),
  apis: { vulkan: metric(null, null, { supported: false }), opengl: metric(null, null, { supported: false }) }, ...extra } } });
const byKey = (view) => Object.fromEntries(view.rows.map((row) => [row.key, row]));

test('métricas tipadas conservan cero, unidades, procedencia y stale; utilización global no se llama 3D', () => {
  const data = snapshot({ encoder: metric(9, '%', { stale: true }) });
  const view = M.viewModel(data), rows = byKey(view);
  assert.equal(view.state, 'active'); assert.equal(view.canQueryApis, true);
  assert.equal(rows.util_overall.value, '0 %'); assert.match(rows.util_overall.label, /overall/i);
  assert.equal(rows.vram_used_mib.value, '0 MiB'); assert.equal(rows.power_limit_w.value, '120 W');
  assert.equal(rows.driver.value, '610.0'); assert.match(rows.cuda.label, /driver/i);
  assert.equal(rows.encoder.stale, true); assert.equal(rows.encoder.source, 'NVML'); assert.equal(rows.encoder.ts, 100);
  assert.equal(rows.encoder.unit, '%');
  assert.equal(rows.engine_3d.value, 'Not available'); assert.equal(rows.engine_copy.supported, false);
  assert.equal(byKey(M.viewModel(snapshot({ encoder: metric(null, '%') }))).encoder.supported, true);
});

test('GPU dormida/desactivada/sin lector/sin estado nunca habilitan consulta; sin NVML activa sí permite acción explícita', () => {
  for (const state of ['asleep', 'disabled', 'unavailable', 'unknown']) {
    const view = M.viewModel(snapshot({ state, reason_code: 'runtime_unknown' }));
    assert.equal(view.canQueryApis, false); assert.ok(view.stateText); assert.ok(view.reason);
  }
  assert.equal(M.viewModel(snapshot({ reason_code: 'nvml_unavailable' })).canQueryApis, true);
  for (const data of [null, {}, { gpu: null }, { gpu: { info: null } }]) {
    const view = M.viewModel(data);
    assert.equal(view.canQueryApis, false); assert.ok(view.rows.every((row) => row.value === 'Not available'));
  }
});

test('datos inválidos y unsupported no filtran valores obsoletos; APIs describen el dispositivo reportado', () => {
  const data = snapshot({ driver: metric('<driver>'), encoder: metric(NaN, '%'), decoder: metric(-1, '%'),
    pcie_gen: metric({ bogus: true }), pcie_width: metric(Infinity),
    engine_3d: metric(90, '%', { supported: false }), apis: {
      vulkan: metric([{ name: 'Intel fixture', api_version: '1.3', device_type: 'integrated' }, { name: '<GPU>', api_version: '1.4' }, {}]),
      opengl: metric({ vendor: 'Mesa', renderer: 'Intel renderer', version: '4.6' }),
    } });
  const rows = byKey(M.viewModel(data));
  for (const key of ['encoder', 'decoder', 'pcie_gen', 'pcie_width', 'engine_3d']) assert.equal(rows[key].value, 'Not available', key);
  assert.match(rows.vulkan.value, /Intel fixture.*1\.3/); assert.match(rows.opengl.value, /Intel renderer.*4\.6/);
  const rendered = M.render(data);
  assert.ok(rendered.includes('&lt;driver&gt;')); assert.ok(rendered.includes('&lt;GPU&gt;'));
  assert.ok(!rendered.includes('<driver>')); assert.ok(rendered.includes('data-gpu-info="util_overall"'));
});

test('medidores instantáneos solo para porcentajes compatibles y dentro de 0..100', () => {
  const data = snapshot();
  let html = M.render(data);
  assert.equal((html.match(/<meter /g) || []).length, 3);
  assert.ok(html.includes('value="0"'));
  assert.ok(!html.split('data-gpu-info="engine_3d"')[1].split('</div>')[0].includes('<meter'));
  data.gpu.info.encoder.value = 150;
  assert.equal(byKey(M.viewModel(data)).encoder.value, 'Not available');
  html = M.render(data); assert.equal((html.match(/<meter /g) || []).length, 2);
});

function browser() {
  const ids = new Map(), listeners = {}, changes = [], stats = [];
  const clock = { now: 1000 };
  const document = { readyState: 'loading', getElementById: (id) => ids.get(id), activeElement: null,
    addEventListener: (key, fn) => { (listeners[key] ||= []).push(fn); } };
  function element() {
    const classes = new Set(), callbacks = {}, attrs = {};
    const node = { dataset: {}, textContent: '', disabled: false, isConnected: true,
      classList: { add: (v) => classes.add(v), remove: (v) => classes.delete(v), contains: (v) => classes.has(v) },
      setAttribute: (key, value) => { attrs[key] = value; }, getAttribute: (key) => attrs[key],
      appendChild() {}, focus() { document.activeElement = node; }, querySelector: (selector) => ids.get(selector.slice(1)),
      addEventListener: (key, fn) => { (callbacks[key] ||= []).push(fn); },
      async dispatch(key, event = {}) { for (const fn of callbacks[key] || []) await fn({ target: node, ...event }); } };
    Object.defineProperty(node, 'id', { set(id) { ids.set(id, node); }, get() { return [...ids].find(([, n]) => n === node)?.[0]; } });
    Object.defineProperty(node, 'className', { set(value) { value.split(' ').forEach((v) => classes.add(v)); } });
    let html = '';
    Object.defineProperty(node, 'innerHTML', { get() { return html; }, set(value) { html = value; for (const [, id] of value.matchAll(/id="([^"]+)"/g)) element().id = id; } });
    return node;
  }
  document.createElement = element; document.body = element(); document.activeElement = element();
  let calls = 0, resolve;
  const window = { RogUiUtils: U, i18n: { register() {}, onChange: (fn) => changes.push(fn) },
    rog: { onStats: (fn) => stats.push(fn), getGpuApis: () => { calls++; return new Promise((done) => { resolve = done; }); } } };
  class TestDate extends Date { static now() { return clock.now; } }
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document, Date: TestDate }, { filename: file });
  window.RogGpuInfo.init(); window.RogGpuInfo.init();
  return { window, document, get: (id) => ids.get('gpu-info-' + id), calls: () => calls,
    push(data) { stats.forEach((fn) => fn(data)); }, resolve: (value) => resolve(value),
    async key(key, shiftKey = false) {
      const event = { key, shiftKey, preventDefault() { this.defaultPrevented = true; } };
      for (const fn of listeners.keydown || []) await fn(event);
      return event;
    },
    api: window.RogGpuInfo, subscriberCount: () => stats.length, changes, clock };
}

test('controlador: abrir/ticks no consultan APIs, consulta explícita única; sleeping revoca capacidad incluso durante respuesta', async () => {
  const b = browser(); assert.equal(b.subscriberCount(), 1);
  b.push(snapshot()); b.api.open(); assert.equal(b.calls(), 0);
  const pending = b.get('query').dispatch('click'); assert.equal(b.calls(), 1);
  const cached = b.get('query').dispatch('click'); assert.equal(b.calls(), 1); await cached;
  b.get('query').focus(); b.push(snapshot({ state: 'asleep' })); assert.equal(b.get('query').disabled, true);
  assert.equal(b.document.activeElement, b.get('close'));
  b.resolve({ ok: true, ...snapshot().gpu.info }); await pending;
  assert.equal(b.get('query').disabled, true);
  await b.get('query').dispatch('click'); assert.equal(b.calls(), 1);
});

test('controlador: botón/fondo/Escape cierran y restauran foco; error de APIs queda visible y permite reintentar', async () => {
  const b = browser(), trigger = b.document.activeElement;
  b.push(snapshot()); b.api.open(trigger);
  assert.equal(b.document.activeElement, b.get('close'));
  const pending = b.get('query').dispatch('click'); b.resolve({ ok: false }); await pending;
  assert.equal(b.get('query').disabled, false); assert.ok(b.get('status').textContent);
  await b.get('close').dispatch('click'); assert.equal(b.document.activeElement, trigger);
  assert.equal(b.get('modal').classList.contains('hidden'), true);
  b.api.open(trigger); await b.get('modal').dispatch('click'); assert.equal(b.get('modal').classList.contains('hidden'), true);
  b.api.open(trigger); await b.key('Escape'); assert.equal(b.get('modal').classList.contains('hidden'), true);
});

test('modal conserva foco de origen al abrir dos veces y Tab/Shift+Tab permanecen dentro', async () => {
  const b = browser(), trigger = b.document.activeElement;
  b.push(snapshot()); b.api.open(trigger); b.api.open();
  assert.equal((await b.key('Tab')).defaultPrevented, true);
  assert.equal(b.document.activeElement, b.get('query'));
  assert.equal((await b.key('Tab', true)).defaultPrevented, true);
  assert.equal(b.document.activeElement, b.get('close'));
  await b.key('Escape'); assert.equal(b.document.activeElement, trigger);
});

test('APIs consultadas permanecen en caché 300s y solo una nueva acción tras vencer vuelve a consultar', async () => {
  const b = browser(); b.push(snapshot()); b.api.open();
  let pending = b.get('query').dispatch('click'); b.resolve({ ok: true, apis: snapshot().gpu.info.apis }); await pending;
  b.clock.now += 299999;
  const cached = b.get('query').dispatch('click'); assert.equal(b.calls(), 1); await cached;
  b.clock.now++;
  pending = b.get('query').dispatch('click'); assert.equal(b.calls(), 2);
  b.resolve({ ok: true, apis: snapshot().gpu.info.apis }); await pending;
});

test('APIs de la caché vencida se marcan antiguas sin consultar automáticamente', async () => {
  const b=browser(); b.push(snapshot()); b.api.open();
  const pending=b.get('query').dispatch('click');
  b.resolve({apis:{opengl:metric({renderer:'Fixture',version:'4.6'})}}); await pending;
  b.clock.now+=300000; b.push(snapshot());
  assert.equal(b.calls(),1);
  assert.ok(b.get('body').innerHTML.includes('Outdated sample'));
});

test('UMD registra textos completos en ocho idiomas y traduce modelo/render', () => {
  const registered = {}, window = { RogUiUtils: U, i18n: { register: (map) => Object.assign(registered, map) } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window }, { filename: file });
  const langs = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  assert.ok(Object.keys(registered).length >= 25);
  for (const [key, map] of Object.entries(registered)) {
    assert.deepEqual(Object.keys(map).sort(), [...langs].sort(), key);
    langs.forEach((lang) => assert.ok(map[lang]?.trim(), key + '.' + lang));
  }
  for (const lang of langs) {
    window.t = (key) => registered[key]?.[lang] || key;
    const view = window.RogGpuInfo.viewModel(snapshot({ reason_code: 'nvml_unavailable' }));
    assert.equal(view.stateText, registered['gpu.info.state_active'][lang]);
    assert.equal(byKey(view).driver.label, registered['gpu.info.driver'][lang]);
    assert.ok(!window.RogGpuInfo.render(snapshot()).includes('gpu.info.'));
  }
});
