'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const amd = require('../renderer/amdgpu-panel');

const card = {
  card: 'card1', name: 'Radeon RX 7600S', power_cap_w: 85.4, power_cap_min_w: 45, power_cap_max_w: 100.9,
  power_cap_default_w: 90, perf_level: 'auto', perf_levels: ['auto', 'low', 'high', 'manual'], vram_mb: 8176,
};

test('cardView: range from the kernel, rounded inward; unknown levels dropped', () => {
  const v = amd.cardView(card);
  assert.equal(v.canCap, true);
  assert.deepEqual([v.min, v.max, v.cur, v.def], [45, 100, 85, 90]);
  assert.deepEqual(v.levels, ['auto', 'low', 'high']);
  assert.equal(v.level, 'auto');
});

test('cardView: no min/max means no power-limit control', () => {
  const v = amd.cardView({ card: 'card0', power_cap_w: 50, perf_level: 'manual' });
  assert.equal(v.canCap, false);
  assert.equal(v.canLevel, false);
  assert.equal(amd.capRequest(v, 50), null);
  assert.equal(amd.resetRequest(v), null);
});

test('requests stay inside the card range and the known levels', () => {
  const v = amd.cardView(card);
  assert.deepEqual(amd.capRequest(v, 60), { card: 'card1', action: 'power-cap', value: 60 });
  assert.equal(amd.capRequest(v, 44), null);
  assert.equal(amd.capRequest(v, 101), null);
  assert.equal(amd.capRequest(v, 60.5), null);
  assert.deepEqual(amd.resetRequest(v), { card: 'card1', action: 'power-cap-reset', value: null });
  assert.deepEqual(amd.levelRequest(v, 'low'), { card: 'card1', action: 'perf-level', value: 'low' });
  assert.equal(amd.levelRequest(v, 'manual'), null);
});

test('the panel is loaded before power.js and every request passes priv.amdgpuArgs', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('amdgpu-panel.js') > 0 && html.indexOf('amdgpu-panel.js') < html.indexOf('power.js'));
  const priv = require('../priv');
  const v = amd.cardView(card);
  for (const r of [amd.capRequest(v, 70), amd.resetRequest(v), amd.levelRequest(v, 'high')]) {
    assert.ok(priv.amdgpuArgs(r.card, r.action, r.value), JSON.stringify(r));
  }
});

/* ---------------- DOM tests (dom-shim + V8 coverage on amdgpu-panel.js) ---------------- */

const { createEnv, loadClassic } = require('./helpers/dom-shim');

function matchesSel(node, sel) {
  if (!node || !sel || sel.startsWith('#')) return false;
  if (sel.startsWith('.')) return node.classList && node.classList.contains(sel.slice(1));
  return node.tagName === sel.toUpperCase();
}

function findAll(root, sel, out = []) {
  for (const c of root.children || []) {
    if (matchesSel(c, sel)) out.push(c);
    findAll(c, sel, out);
  }
  return out;
}

function withTreeQuery(el) {
  el.querySelector = (sel) => {
    const lastOfType = sel.endsWith(':last-of-type');
    const clean = lastOfType ? sel.slice(0, -':last-of-type'.length) : sel;
    const all = findAll(el, clean);
    return (lastOfType ? all[all.length - 1] : all[0]) || null;
  };
  el.querySelectorAll = (sel) => findAll(el, sel);
  return el;
}

function setupAmd(opts = {}) {
  const registered = [];
  const env = createEnv({
    rog: opts.rog,
    i18n: { register: opts.throwRegister ? () => { throw new Error('boom'); } : (d) => registered.push(d) },
  });
  const origCreate = env.document.createElement.bind(env.document);
  env.document.createElement = (tag) => withTreeQuery(origCreate(tag));
  if (opts.withT !== false) {
    env.window.t = (k, vars) => (vars ? `${k}:${JSON.stringify(vars)}` : k);
  }
  loadClassic(env, 'amdgpu-panel.js');
  const container = withTreeQuery(env.document.createElement('div'));
  return { env, api: env.window.RogAmdGpu, container, registered };
}

const flush = () => new Promise((r) => setImmediate(r));

test('render: registers i18n strings and tolerates a throwing i18n.register', () => {
  const ok = setupAmd();
  assert.ok(ok.registered.length === 1 && ok.registered[0]['power.amd_title']);
  assert.doesNotThrow(() => setupAmd({ throwRegister: true }));
});

test('render: returns 0 for missing container, missing getAmdGpu, rejected call, or empty cards', async () => {
  const noFn = setupAmd({ rog: { getAmdGpu: undefined } });
  assert.equal(await noFn.api.render(noFn.container), 0);
  assert.equal(await noFn.api.render(null), 0);

  const rejected = setupAmd({ rog: { getAmdGpu: () => Promise.reject(new Error('nope')) } });
  assert.equal(await rejected.api.render(rejected.container), 0);

  const empty = setupAmd({ rog: { getAmdGpu: () => Promise.resolve({ cards: [] }) } });
  assert.equal(await empty.api.render(empty.container), 0);

  const malformed = setupAmd({ rog: { getAmdGpu: () => Promise.resolve({}) } });
  assert.equal(await malformed.api.render(malformed.container), 0);
});

test('render: full card supports slider, apply (ok/err/no-err/throw/bad), reset, level select, and ok banner', async () => {
  const calls = [];
  let nextSet = { ok: true };
  const { api, container } = setupAmd({
    withT: false,
    rog: {
      getAmdGpu: () => Promise.resolve({ cards: [card] }),
      setAmdGpu: (p) => {
        calls.push(p);
        if (nextSet instanceof Error) return Promise.reject(nextSet);
        return Promise.resolve(nextSet);
      },
    },
  });

  assert.equal(await api.render(container), 1);
  const slider = container.querySelector('input');
  const val = container.querySelector('.amd-val');
  const applyCap = container.querySelectorAll('.amd-apply')[0];
  const resetBtn = container.querySelector('.amd-reset');
  const sel = container.querySelector('select');
  const applyLevel = container.querySelectorAll('.amd-apply')[1];
  const status = container.querySelector('.amd-status:last-of-type');

  assert.equal(slider.min, '45');
  assert.equal(slider.max, '100');
  assert.equal(slider.value, '85');
  assert.equal(val.textContent, '85 W');
  assert.equal(sel.children.length, 3);
  assert.equal(sel.children[0].selected, true);

  // Slider input updates live label
  slider.value = '70';
  slider.dispatchEvent({ type: 'input' });
  assert.equal(val.textContent, '70 W');

  // Bad payload (out of range) -> error, no IPC call
  slider.value = '120';
  applyCap.click();
  await flush();
  assert.equal(calls.length, 0);
  assert.equal(status.textContent, 'power.amd_bad_value');
  assert.equal(status.className, 'amd-status err');

  // Error response with explicit err string
  slider.value = '70';
  nextSet = { ok: false, err: 'denied' };
  applyCap.click();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { card: 'card1', action: 'power-cap', value: 70 });
  assert.equal(status.textContent, 'denied');
  assert.equal(status.className, 'amd-status err');

  // Error response without err string falls back to power.amd_failed
  nextSet = { ok: false };
  applyCap.click();
  await flush();
  assert.equal(status.textContent, 'power.amd_failed');
  assert.equal(status.className, 'amd-status err');

  // Thrown error shows message
  nextSet = new Error('pkexec cancelled');
  applyCap.click();
  await flush();
  assert.match(status.textContent, /pkexec cancelled/);
  assert.equal(status.className, 'amd-status err');

  // Successful cap apply rerenders with ok status banner
  nextSet = { ok: true };
  applyCap.click();
  await flush();
  const okStatus = container.querySelector('.amd-status:last-of-type');
  assert.equal(okStatus.textContent, 'power.amd_applied');
  assert.equal(okStatus.className, 'amd-status ok');

  // Reset button
  container.querySelector('.amd-reset').click();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), { card: 'card1', action: 'power-cap-reset', value: null });
  assert.equal(container.querySelector('.amd-status:last-of-type').className, 'amd-status ok');

  // Perf level select + Apply
  const sel2 = container.querySelector('select');
  sel2.value = 'high';
  container.querySelectorAll('.amd-apply')[1].click();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), { card: 'card1', action: 'perf-level', value: 'high' });
  assert.equal(container.querySelector('.amd-status:last-of-type').className, 'amd-status ok');
  assert.ok(resetBtn);
  assert.ok(applyLevel);
});

test('render: card with no power cap and no perf level omits controls; cap without default omits reset', async () => {
  const noCap = { card: 'card0', power_cap_w: 50, perf_level: 'manual' };
  const capNoDef = {
    card: 'card2', power_cap_w: 60, power_cap_min_w: 40, power_cap_max_w: 80,
    perf_level: 'manual', perf_levels: [],
  };
  const { api, container } = setupAmd({
    rog: { getAmdGpu: () => Promise.resolve({ cards: [noCap, capNoDef] }) },
  });

  assert.equal(await api.render(container), 2);
  const cards = container.querySelectorAll('.amd-card');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].querySelector('input'), null);
  assert.equal(cards[0].querySelector('select'), null);
  assert.match(cards[0].querySelector('.dim').textContent, /power\.amd_no_cap/);
  assert.ok(cards[1].querySelector('input'));
  assert.equal(cards[1].querySelector('.amd-reset'), null);
  assert.match(cards[1].querySelector('.amd-title').textContent, /card2/);
});
