'use strict';
// Fans page: Apply writes only what was edited, over the saved curve, in the active profile.
//
// Interface these tests rely on (nothing new is added to the page's API):
//  - createFanPage({ index, container, document, rog, storage, graph }), then
//    update(snapshot, fanCfg) once per tick, as app.js does. fanCfg is null or whatever the
//    old fan dialog cached, which may belong to another profile or be out of date.
//  - The active profile is snapshot.ppd_profile, else snapshot.asus_profile (fanCfg.profile
//    only counts when the snapshot names none). 'power-saver' is 'quiet' for getFanConfig and
//    setFanConfig. No profile at all means nothing is written.
//  - The saved curve comes from rog.getFanConfig(profile), answered as { ok, profile, curves,
//    cap, max_rpm, calibration }. Apply reads it again before rog.setFanConfig(
//    { profile, curves, capByFan }), which replaces the whole saved profile.
//  - Apply is [data-v25-fan="apply-btn"]. A press does nothing while it is `disabled`, as in a
//    browser. v25-page-fans.test.js clicks through `disabled` and expects a write without a new
//    edit, so the "nothing edited" and "not loaded" guards belong on `disabled`, not inside the
//    click handler; an Apply that arrives while the first read is in flight uses that read.
//  - A reason for a disabled Apply or a refused write is shown in [data-v25-fan="status-msg"].
//  - After a successful Apply, the other fan pages of the same module refresh their saved base
//    by their next tick, with no extra option or wiring.
//  - If the re-read shows a saved curve for the edited fan (temps or PWM values, never the cap)
//    that is not the one the page loaded, nothing is written: the new saved curve is shown, the
//    edit is dropped and status-msg says so. Only the getFanConfig re-read decides this: a fanCfg
//    passed to update() does not move the loaded curve while an edit is pending. An Apply that
//    uses the first read has no earlier curve to compare. A curve this page itself sent is not
//    such a change, even when setFanConfig stored it and then reported a failure; that Apply can
//    be pressed again.
const test = require('node:test');
const assert = require('node:assert/strict');
const PageFans = require('../renderer/v25-page-fans.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const TEMPS = [30, 40, 50, 60, 70, 80, 90, 100];
// PWM values that do not survive a trip through percent, so an untouched point must be exact.
const PWMS = {
  performance: [37, 53, 83, 113, 153, 193, 233, 252],
  balanced: [22, 43, 63, 93, 133, 173, 213, 242],
  quiet: [12, 27, 48, 73, 108, 153, 203, 237],
};
const CAPS = {
  performance: { cpu: 6500, gpu: 6400, mid: 6300 },
  balanced: { cpu: 5500, gpu: 5400, mid: 5300 },
  quiet: { cpu: 4500, gpu: 4400, mid: 4300 },
};

const curve = (pwms, bump = 0) => ({ temps: TEMPS.slice(), pwms: pwms.map((v) => v + bump) });
const savedStore = () => Object.fromEntries(Object.keys(PWMS).map((name) => [name, {
  curves: { cpu: curve(PWMS[name]), gpu: curve(PWMS[name], 1), mid: curve(PWMS[name], 2) },
  cap: { ...CAPS[name] },
}]));
const toPct = (pwm) => Math.round((pwm / 255) * 100);
// The curve after typing `pct` into one point.
const withPoint = (base, i, pct) => ({
  temps: base.temps.slice(),
  pwms: base.pwms.map((v, n) => (n === i ? Math.round((pct * 255) / 100) : v)),
});

/* ---------- fake window.rog: a saved store that answers like the main process ---------- */

function fakeRog(store = savedStore()) {
  const rog = {
    store,
    reads: [],
    writes: [],
    hold: false, // true: getFanConfig answers only on release()
    pending: [],
    answer: null, // override: (profile) => reply, or an Error to reject
    reply(profile) {
      if (rog.answer) return rog.answer(profile);
      const saved = rog.store[profile];
      if (!saved) return { ok: false, err: `no curves for ${profile}` };
      return structuredClone({ ok: true, profile, curves: saved.curves, cap: saved.cap, max_rpm: {}, calibration: {} });
    },
    getFanConfig(profile) {
      rog.reads.push(profile);
      return new Promise((resolve, reject) => {
        const send = () => {
          const out = rog.reply(profile);
          if (out instanceof Error) reject(out);
          else resolve(out);
        };
        if (rog.hold) rog.pending.push({ profile, send });
        else send();
      });
    },
    async setFanConfig(payload) {
      rog.writes.push(structuredClone(payload));
      rog.store[payload.profile] = structuredClone({ curves: payload.curves, cap: payload.capByFan || {} });
      return { ok: true };
    },
    release(profile) {
      const due = rog.pending.filter((p) => !profile || p.profile === profile);
      rog.pending = rog.pending.filter((p) => !due.includes(p));
      for (const p of due) p.send();
    },
  };
  return rog;
}

/* ---------- a small DOM that parses the markup the page writes ---------- */

const decode = (s) => String(s)
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

function createDom(lang) {
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = []; // elements and { text } entries, in order
      this.listeners = {};
      this.style = {};
      this.value = this.attrs.value ?? '';
      this.classList = {
        contains: (c) => this.classes().includes(c),
        add: (...cs) => { this.attrs.class = [...new Set([...this.classes(), ...cs])].join(' '); },
        remove: (...cs) => { this.attrs.class = this.classes().filter((c) => !cs.includes(c)).join(' '); },
      };
    }
    classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); if (n === 'value') this.value = String(v); }
    removeAttribute(n) { delete this.attrs[n]; }
    appendChild(node) { this.nodes.push(node); return node; }
    replaceChildren(...nodes) { this.nodes = nodes; }
    get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : n.text)).join(''); }
    set textContent(v) { const s = String(v ?? ''); this.nodes = s ? [{ text: s }] : []; }
    set innerHTML(html) {
      this.nodes = [];
      const stack = [this];
      const re = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = re.exec(String(html || '')))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) { top.nodes.push({ text: decode(m[4]) }); continue; }
        if (m[1]) { if (stack.length > 1 && top.tagName === m[2].toUpperCase()) stack.pop(); continue; }
        const attrs = {};
        const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
        let a;
        while ((a = attrRe.exec(m[3]))) attrs[a[1]] = a[2] !== undefined ? decode(a[2]) : '';
        const el = top.appendChild(new El(m[2], attrs));
        if (!/\/\s*$/.test(m[3]) && el.tagName !== 'INPUT') stack.push(el);
      }
    }
    matches(part) {
      const tag = /^[a-zA-Z][\w-]*/.exec(part);
      if (tag && this.tagName !== tag[0].toUpperCase()) return false;
      return [...part.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)]
        .every((x) => this.getAttribute(x[1]) !== null && (x[2] === undefined || this.getAttribute(x[1]) === x[2]));
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (el) => el.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    emit(type) { for (const fn of (this.listeners[type] || []).slice()) fn({ type, target: this }); }
    click() { this.emit('click'); }
    focus() { doc.activeElement = this; }
  }
  const container = new El('section');
  doc = {
    documentElement: new El('html', { lang }),
    body: new El('body'),
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  doc.body.appendChild(container);
  return { doc, container };
}

const graph = {
  createRingBuffer: () => { const a = []; return { push: (v) => a.push(v), slice: () => a.slice() }; },
  createGraphController: () => ({ update() {}, setLabels() {}, destroy() {} }),
};

/* ---------- driving a page ---------- */

const snapshot = (profile) => ({
  ...(profile ? { ppd_profile: profile } : {}),
  cpu: { model: 'Intel Core i9-13980HX', tjmax: 100, package_temp: 68 },
  gpu: { name: 'NVIDIA GeForce RTX 4080', slowdown_temp: 87, temp: 62 },
  fans: [
    { label: 'cpu_fan', rpm: 3600, percent: 50, max_rpm: 7000 },
    { label: 'gpu_fan', rpm: 3300, percent: 48, max_rpm: 6800 },
    { label: 'mid_fan', rpm: 3900, percent: 52, max_rpm: 7500 },
  ],
});

async function flush() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function openPage(t, rog, { index = 0, lang = 'en' } = {}) {
  const { doc, container } = createDom(lang);
  const page = PageFans.createFanPage({ index, container, document: doc, rog, storage: null, graph });
  t.after(() => page.destroy());
  const el = (selector) => container.querySelector(selector);
  return {
    async tick(profile, fanCfg = null) {
      page.update(snapshot(profile), fanCfg);
      await flush();
    },
    apply: () => el('[data-v25-fan="apply-btn"]'),
    async press() {
      const button = el('[data-v25-fan="apply-btn"]');
      if (!button.disabled) button.click();
      await flush();
    },
    // Type a speed into one curve point; a disabled or absent input takes nothing.
    edit(i, pct) {
      const input = el(`[data-v25-fan-pct="${i}"]`);
      if (!input || input.disabled) return;
      input.value = String(pct);
      input.emit('change');
    },
    editTemp(i, temp) {
      const input = el(`[data-v25-fan-temp="${i}"]`);
      if (!input || input.disabled) return;
      input.value = String(temp);
      input.emit('change');
    },
    shown: () => TEMPS.map((_, i) => ({
      temp: Number(el(`[data-v25-fan-temp="${i}"]`)?.value),
      pct: Number(el(`[data-v25-fan-pct="${i}"]`)?.value),
    })),
    reason() {
      const msg = el('[data-v25-fan="status-msg"]');
      return msg && !msg.hidden ? msg.textContent.trim() : '';
    },
  };
}

const view = (c) => c.temps.map((temp, i) => ({ temp, pct: toPct(c.pwms[i]) }));

async function loadedPage(t, rog, profile, opts) {
  const page = openPage(t, rog, opts);
  await page.tick(profile);
  await page.tick(profile);
  return page;
}

/* ---------- tests ---------- */

test('Saver shows the saved quiet curve and Apply writes quiet over it, changing only the edit', async (t) => {
  const rog = fakeRog();
  const saved = savedStore().quiet;
  const page = await loadedPage(t, rog, 'power-saver');

  assert.deepEqual(page.shown(), view(saved.curves.cpu), 'the editor starts from the saved quiet curve');
  page.edit(1, 44);
  await page.tick('power-saver');
  await page.press();

  assert.equal(rog.writes.length, 1);
  assert.equal(rog.writes[0].profile, 'quiet');
  assert.deepEqual(rog.writes[0].curves, { ...saved.curves, cpu: withPoint(saved.curves.cpu, 1, 44) });
  assert.deepEqual(rog.writes[0].capByFan, saved.cap);
  assert.deepEqual([...new Set(rog.reads)], ['quiet'], 'power-saver never reaches the fan API');
});

test('Apply is disabled until the saved curve arrives, and a placeholder is never written', async (t) => {
  const rog = fakeRog();
  rog.hold = true;
  const saved = savedStore().performance.curves.cpu;
  const page = openPage(t, rog);
  await page.tick('performance');

  assert.equal(page.apply().disabled, true, 'disabled while the saved curve is loading');
  page.edit(1, 44);
  await page.tick('performance');
  await page.press();
  assert.equal(page.apply().disabled, true);
  assert.equal(rog.writes.length, 0);

  rog.hold = false;
  rog.release();
  await page.tick('performance');
  const others = (list) => list.filter((_, i) => i !== 1);
  assert.deepEqual(others(page.shown()), others(view(saved)), 'the loaded curve replaces the placeholder');

  page.edit(2, 45);
  assert.equal(page.apply().disabled, false, 'enabled once loaded and edited');
  await page.press();
  assert.equal(rog.writes.length, 1);
  const written = rog.writes[0].curves.cpu;
  assert.deepEqual(others(written.pwms), others(withPoint(saved, 2, 45).pwms));
});

test('a failed read keeps Apply disabled with a reason and writes nothing', async (t) => {
  const failures = [
    ['refused', () => ({ ok: false, err: 'missing file' })],
    ['rejected', () => new Error('ipc down')],
    ['no curves', (profile) => ({ ok: true, profile })],
    ['no reader', null],
  ];
  for (const [name, answer] of failures) {
    const rog = fakeRog();
    rog.answer = answer;
    if (!answer) delete rog.getFanConfig;
    const page = await loadedPage(t, rog, 'performance');

    assert.equal(page.apply().disabled, true, `${name}: disabled`);
    assert.notEqual(page.reason(), '', `${name}: a reason is shown`);
    page.edit(1, 44);
    await page.tick('performance');
    await page.press();
    assert.equal(page.apply().disabled, true, `${name}: still disabled after an edit`);
    assert.equal(rog.writes.length, 0, `${name}: nothing written`);
  }
});

test('saved curves without one for this fan leave nothing to write', async (t) => {
  const rog = fakeRog();
  delete rog.store.performance.curves.cpu;
  const page = await loadedPage(t, rog, 'performance');

  assert.equal(page.apply().disabled, true);
  page.edit(1, 44);
  await page.press();
  assert.equal(rog.writes.length, 0);
});

test('an unknown active profile writes nothing', async (t) => {
  const rog = fakeRog();
  const page = await loadedPage(t, rog, null);

  assert.equal(page.apply().disabled, true);
  page.edit(1, 44);
  await page.press();
  assert.equal(rog.writes.length, 0);
});

test('Apply with no edits writes nothing', async (t) => {
  const rog = fakeRog();
  const page = await loadedPage(t, rog, 'performance');

  await page.press();
  await page.tick('performance');
  await page.press();
  assert.equal(rog.writes.length, 0, 'loaded and untouched');

  page.edit(1, 44);
  await page.press();
  assert.equal(rog.writes.length, 1);
  await page.press();
  assert.equal(rog.writes.length, 1, 'nothing new since the last Apply');
});

test('an edit of a temperature alone is applied too', async (t) => {
  const rog = fakeRog();
  const saved = savedStore().performance;
  const page = await loadedPage(t, rog, 'performance');

  page.editTemp(1, 42);
  await page.press();

  assert.equal(rog.writes.length, 1);
  const temps = saved.curves.cpu.temps.map((v, i) => (i === 1 ? 42 : v));
  assert.deepEqual(rog.writes[0].curves, { ...saved.curves, cpu: { temps, pwms: saved.curves.cpu.pwms } });
  assert.deepEqual(rog.writes[0].capByFan, saved.cap);
});

test('Apply reads the saved curves again, replacing only the edited fan', async (t) => {
  const rog = fakeRog();
  const loaded = savedStore().performance.curves.cpu;
  const page = await loadedPage(t, rog, 'performance');
  page.edit(1, 44);

  // Saved from elsewhere after this page loaded.
  const newer = { gpu: curve(PWMS.quiet, 5), mid: curve(PWMS.balanced, 5) };
  const newerCaps = { cpu: 5000, gpu: 5100, mid: 5200 };
  Object.assign(rog.store.performance.curves, structuredClone(newer));
  rog.store.performance.cap = { ...newerCaps };
  await page.press();

  assert.equal(rog.writes.length, 1);
  assert.deepEqual(rog.writes[0].curves, { ...newer, cpu: withPoint(loaded, 1, 44) });
  assert.deepEqual(rog.writes[0].capByFan, newerCaps);
});

test('a failed read at Apply time writes nothing and keeps the edit', async (t) => {
  for (const answer of [() => ({ ok: false, err: 'busy' }), () => new Error('ipc down')]) {
    const rog = fakeRog();
    const page = await loadedPage(t, rog, 'performance');
    const cached = rog.reply('performance'); // the old dialog's copy of the same profile
    await page.tick('performance', cached);
    page.edit(1, 44);

    rog.answer = answer;
    await page.press();

    assert.equal(rog.writes.length, 0);
    assert.equal(page.shown()[1].pct, 44);
    assert.notEqual(page.reason(), '');
  }
});

test('after Apply the next ticks do not bring the old curve back', async (t) => {
  const rog = fakeRog();
  const saved = savedStore().performance.curves.cpu;
  const stale = rog.reply('performance');
  const page = await loadedPage(t, rog, 'performance');
  await page.tick('performance', stale);
  page.edit(1, 44);
  await page.press();
  assert.equal(rog.writes.length, 1);

  const after = view(withPoint(saved, 1, 44));
  for (const fanCfg of [null, stale, structuredClone(stale), null]) {
    await page.tick('performance', fanCfg);
    assert.deepEqual(page.shown(), after);
  }
});

test('the active profile decides the curve, not the profile open in the old dialog', async (t) => {
  const rog = fakeRog();
  const saved = savedStore().performance;
  const otherTab = rog.reply('quiet');
  const page = await loadedPage(t, rog, 'performance');
  await page.tick('performance', otherTab);
  assert.deepEqual(page.shown(), view(saved.curves.cpu));

  page.edit(1, 44);
  await page.tick('performance', structuredClone(otherTab));
  await page.press();

  assert.equal(rog.writes.length, 1);
  assert.equal(rog.writes[0].profile, 'performance');
  assert.deepEqual(rog.writes[0].curves, { ...saved.curves, cpu: withPoint(saved.curves.cpu, 1, 44) });
  assert.deepEqual(rog.writes[0].capByFan, saved.cap);
});

test("without a reader, another profile's cached curve is never written", async (t) => {
  const rog = fakeRog();
  const otherTab = rog.reply('quiet');
  delete rog.getFanConfig;
  const page = openPage(t, rog);
  await page.tick('performance', otherTab);

  page.edit(1, 44);
  assert.equal(page.apply().disabled, true);
  await page.press();
  assert.equal(rog.writes.length, 0);
});

test('unsaved edits are not applied to the profile that becomes active', async (t) => {
  const rog = fakeRog();
  const { balanced, performance } = savedStore();
  const page = await loadedPage(t, rog, 'performance');
  page.edit(1, 44);

  await page.tick('balanced');
  await page.tick('balanced');
  assert.deepEqual(page.shown(), view(balanced.curves.cpu));
  await page.press();
  assert.equal(rog.writes.length, 0);

  page.edit(2, 45);
  await page.press();
  assert.equal(rog.writes.length, 1);
  assert.equal(rog.writes[0].profile, 'balanced');
  assert.deepEqual(rog.writes[0].curves, { ...balanced.curves, cpu: withPoint(balanced.curves.cpu, 2, 45) });
  assert.deepEqual(rog.writes[0].capByFan, balanced.cap);
  assert.deepEqual(rog.store.performance, performance);
});

test('a late answer for the previous profile does not replace the active curve', async (t) => {
  const rog = fakeRog();
  rog.hold = true;
  const { balanced } = savedStore();
  const page = openPage(t, rog);
  await page.tick('performance');
  await page.tick('balanced');

  rog.hold = false;
  rog.release('balanced');
  await flush();
  rog.release();
  await page.tick('balanced');

  assert.deepEqual(page.shown(), view(balanced.curves.cpu));
  page.edit(1, 44);
  await page.press();
  assert.equal(rog.writes.length, 1);
  assert.equal(rog.writes[0].profile, 'balanced');
  assert.deepEqual(rog.writes[0].curves, { ...balanced.curves, cpu: withPoint(balanced.curves.cpu, 1, 44) });
});

test('a profile change while Apply is reading never carries the edit into the new profile', async (t) => {
  const rog = fakeRog();
  const { balanced, performance } = savedStore();
  const page = await loadedPage(t, rog, 'performance');
  page.edit(1, 44);

  rog.hold = true;
  await page.press();
  await page.tick('balanced');
  rog.hold = false;
  rog.release();
  await page.tick('balanced');

  // Writing nothing is fine; so is finishing the Apply in the profile it was pressed in.
  for (const write of rog.writes) {
    assert.equal(write.profile, 'performance');
    assert.deepEqual(write.curves, { ...performance.curves, cpu: withPoint(performance.curves.cpu, 1, 44) });
  }
  assert.deepEqual(rog.store.balanced, balanced);
  assert.deepEqual(page.shown(), view(balanced.curves.cpu));
});

test('after one page applies, another page shows the newly saved curve', async (t) => {
  const rog = fakeRog();
  const cpuPage = await loadedPage(t, rog, 'performance');
  const gpuPage = await loadedPage(t, rog, 'performance', { index: 1 });

  const newerGpu = curve(PWMS.quiet, 5);
  rog.store.performance.curves.gpu = structuredClone(newerGpu);
  cpuPage.edit(1, 44);
  await cpuPage.press();
  await gpuPage.tick('performance');

  assert.deepEqual(gpuPage.shown(), view(newerGpu));
});

test('two pages with edits both survive their Apply', async (t) => {
  const rog = fakeRog();
  const saved = savedStore().performance.curves;
  const cpuPage = await loadedPage(t, rog, 'performance');
  const gpuPage = await loadedPage(t, rog, 'performance', { index: 1 });
  cpuPage.edit(1, 44);
  gpuPage.edit(2, 45);

  await cpuPage.press();
  await gpuPage.tick('performance');
  assert.deepEqual(gpuPage.shown(), view(withPoint(saved.gpu, 2, 45)), 'the other draft stays');
  await gpuPage.press();

  assert.equal(rog.writes.length, 2);
  assert.deepEqual(rog.store.performance.curves, {
    cpu: withPoint(saved.cpu, 1, 44),
    gpu: withPoint(saved.gpu, 2, 45),
    mid: saved.mid,
  });
});

test('the reason for a disabled Apply is written in all eight languages', async (t) => {
  const reasons = [];
  for (const lang of LANGS) {
    const rog = fakeRog();
    rog.answer = () => ({ ok: false, err: 'missing file' });
    const page = await loadedPage(t, rog, 'performance', { lang });
    const reason = page.reason();
    assert.notEqual(reason, '', `${lang}: a reason is shown`);
    assert.doesNotMatch(reason, /\{\w+\}|^fans\./, `${lang}: translated text`);
    reasons.push(reason);
  }
  assert.equal(new Set(reasons).size, LANGS.length);
});

/* ---------- the saved curve of the edited fan changed after the page loaded it ---------- */

const withTemp = (base, i, temp) => ({ temps: base.temps.map((v, n) => (n === i ? temp : v)), pwms: base.pwms.slice() });

test('a saved curve changed elsewhere is not overwritten: the new one is loaded and the edit is gone', async (t) => {
  const changes = [
    ['every speed, saved after the edit', () => curve(PWMS.quiet), 'after'],
    ['one temperature, saved before the edit', (c) => withTemp(c, 1, 42), 'before'],
    ['one PWM step that shows the same percent', (c) => ({ temps: c.temps, pwms: c.pwms.map((v, n) => (n === 2 ? v + 1 : v)) }), 'after'],
    ["the old dialog's copy arriving on a tick before Apply", () => curve(PWMS.quiet), 'tick'],
  ];
  for (const [name, change, when] of changes) {
    const rog = fakeRog();
    const { gpu, cpu } = savedStore().performance.curves;
    const newer = change(cpu);
    const newerMid = curve(PWMS.balanced, 5);
    const save = () => Object.assign(rog.store.performance.curves, structuredClone({ cpu: newer, mid: newerMid }));
    const page = await loadedPage(t, rog, 'performance');
    const stale = rog.reply('performance');

    if (when === 'before') save();
    page.edit(1, 44);
    if (when !== 'before') save();
    if (when === 'tick') await page.tick('performance', rog.reply('performance'));
    await page.press();

    assert.equal(rog.writes.length, 0, `${name}: nothing written`);
    assert.deepEqual(page.shown(), view(newer), `${name}: the new saved curve is shown`);
    assert.equal(page.apply().disabled, true, `${name}: the edit is gone`);
    const message = page.reason();
    assert.notEqual(message, '', `${name}: a message says so`);

    await page.tick('performance', stale);
    await page.tick('performance');
    assert.deepEqual(page.shown(), view(newer), `${name}: the next ticks keep it`);
    assert.equal(page.reason(), message, `${name}: the message is still there`);
    await page.press();
    assert.equal(rog.writes.length, 0, `${name}: a second press writes nothing`);

    page.edit(2, 45);
    await page.press();
    assert.equal(rog.writes.length, 1, `${name}: a new edit can be applied`);
    assert.deepEqual(rog.writes[0].curves, { cpu: withPoint(newer, 2, 45), gpu, mid: newerMid }, `${name}: over the new curve`);
  }
});

test("another page's Apply does not hide that this fan's saved curve changed", async (t) => {
  const rog = fakeRog();
  const cpuPage = await loadedPage(t, rog, 'performance');
  const gpuPage = await loadedPage(t, rog, 'performance', { index: 1 });
  gpuPage.edit(2, 45);
  const newer = curve(PWMS.quiet, 5);
  rog.store.performance.curves.gpu = structuredClone(newer);

  cpuPage.edit(1, 44);
  await cpuPage.press();
  await gpuPage.tick('performance');
  await gpuPage.press();

  assert.equal(rog.writes.length, 1, "only the CPU page's write");
  assert.deepEqual(rog.store.performance.curves.gpu, newer);
  assert.deepEqual(gpuPage.shown(), view(newer));
  assert.notEqual(gpuPage.reason(), '');
});

test('a change of another fan alone does not block the write and is kept', async (t) => {
  const rog = fakeRog();
  const saved = savedStore().performance.curves;
  const page = await loadedPage(t, rog, 'performance', { index: 1 });
  page.edit(1, 44);
  const newerCpu = curve(PWMS.quiet, 5);
  rog.store.performance.curves.cpu = structuredClone(newerCpu);
  await page.press();

  assert.equal(rog.writes.length, 1);
  assert.deepEqual(rog.writes[0].curves, { cpu: newerCpu, gpu: withPoint(saved.gpu, 1, 44), mid: saved.mid });
});

test("the page's own Apply is not taken for a change made elsewhere", async (t) => {
  const rog = fakeRog();
  const saved = savedStore().performance.curves;
  const page = await loadedPage(t, rog, 'performance');

  page.edit(1, 44);
  await page.press();
  page.edit(2, 45);
  await page.press();

  assert.equal(rog.writes.length, 2);
  assert.deepEqual(rog.writes[1].curves, { ...saved, cpu: withPoint(withPoint(saved.cpu, 1, 44), 2, 45) });
});

test('a saved curve removed after the page loaded it writes nothing', async (t) => {
  const rog = fakeRog();
  const page = await loadedPage(t, rog, 'performance');
  page.edit(1, 44);
  delete rog.store.performance.curves.cpu;
  await page.press();
  await page.press();

  assert.equal(rog.writes.length, 0);
  assert.notEqual(page.reason(), '');
});

test('a change found after the profile changed writes nothing and leaves the active curve on screen', async (t) => {
  const rog = fakeRog();
  const { balanced } = savedStore();
  const page = await loadedPage(t, rog, 'performance');
  page.edit(1, 44);
  const newer = curve(PWMS.quiet, 5);
  rog.store.performance.curves.cpu = structuredClone(newer);

  rog.hold = true;
  await page.press();
  await page.tick('balanced');
  rog.hold = false;
  rog.release();
  await page.tick('balanced');

  assert.equal(rog.writes.length, 0);
  assert.deepEqual(rog.store.performance.curves.cpu, newer);
  assert.deepEqual(page.shown(), view(balanced.curves.cpu));
  page.edit(2, 45);
  await page.press();
  assert.equal(rog.writes.length, 1);
  assert.equal(rog.writes[0].profile, 'balanced');
  assert.deepEqual(rog.writes[0].curves, { ...balanced.curves, cpu: withPoint(balanced.curves.cpu, 2, 45) });
});

test('the message about a curve saved elsewhere is written in all eight languages', async (t) => {
  const messages = [];
  for (const lang of LANGS) {
    const failing = fakeRog();
    const other = await loadedPage(t, failing, 'performance', { lang });
    other.edit(1, 44);
    failing.answer = () => ({ ok: false, err: 'busy' });
    await other.press();

    const rog = fakeRog();
    const page = await loadedPage(t, rog, 'performance', { lang });
    page.edit(1, 44);
    rog.store.performance.curves.cpu = curve(PWMS.quiet);
    await page.press();

    const message = page.reason();
    assert.equal(rog.writes.length, 0, `${lang}: nothing written`);
    assert.notEqual(message, '', `${lang}: a message is shown`);
    assert.doesNotMatch(message, /\{\w+\}|^fans\./, `${lang}: translated text`);
    assert.notEqual(message, other.reason(), `${lang}: not the failed-read message`);
    messages.push(message);
  }
  assert.equal(new Set(messages).size, LANGS.length);
});

test('a curve this page sent is not a change made elsewhere when the save reports a failure', async (t) => {
  const rog = fakeRog();
  const save = rog.setFanConfig;
  let failing = true;
  // The main process stores the curves first and reports a failure if the fan service does not restart.
  rog.setFanConfig = async (payload) => {
    const done = await save(payload);
    return failing ? { ok: false, err: 'service' } : done;
  };
  const page = await loadedPage(t, rog, 'performance');
  page.edit(1, 44);
  await page.press();
  assert.equal(rog.writes.length, 1);
  assert.notEqual(page.reason(), '');

  failing = false;
  await page.tick('performance');
  await page.press();

  assert.equal(rog.writes.length, 2, 'the same Apply can be pressed again');
  assert.deepEqual(rog.writes[1], rog.writes[0]);
});
