'use strict';
// Page layout of Thermal, Battery and Power: which blocks, in which order, what they say.
//
// Smallest interface on top of the neighbour page tests (v25-page-{thermal,battery,energy}.test.js).
// A value element holds only its value or "—". Thermal is five .v25-card blocks and Power six; on
// Battery only the charge limit is a card: both graphs and the figures sit on the page itself.
// Controls and facts of the neighbour tests stay: "limit-input" and "limit-apply" in the limit card,
// "energy-now" among the detail rows, the battery flow ("battery") as a second line of the source card,
// "cpu-reason" in the CPU + GPU card.
//   Thermal (data-v25-thermal): cards "throttle", "hottest" (+ "hottest-name") and "hot90" (with the
//       guard-cpu and guard-gpu ceilings in its card), then "list" (heading Sensors), then "graph".
//       hottest is the highest temperature of all readings; hot90 starts with cpu.hot90.
//       list also has one row "cpu-max" (hottest core) and one "cpu-avg" (core average).
//       Every row has one [data-v25-thermal-bar], as wide as its temperature out of 100 °C.
//       The graph card says the current CPU and graphics temperatures.
//   Battery (data-v25-battery): "graph" (charge), "power-graph", the limit card ("limit-switch":
//       <button role="switch" aria-checked>, and "limit-bar" as wide as the limit), then the figures
//       charge, state, health, cycles, power, limit. "cycles-note" explains a reported 0.
//       The switch is on while the limit is under 100; off asks for 100, on asks for 80.
//       While on screen the page asks rog.historyQuery('24h') and draws
//       reply.battery.{pct,watts} over reply.t (epoch s). The graph says the span it really has.
//   Power (data-v25-energy): cards "profile", "source", "total", and one with "cpu-watts" and
//       "gpu-watts"; then "graph" (10 minutes of samples); then "procs": one
//       [data-v25-energy-proc] per process of snapshot.procs, highest demand first, holding its name,
//       a level in words, one [data-v25-energy-bar] and, if CPU power can be read, "x W".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RENDERER = path.resolve(__dirname, '..', 'renderer');
const DASH = '—';

/* ---------- a small DOM (as in v25-s4-wiring.test.js) ---------- */

const decode = (s) => String(s)
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

function matchesOne(el, part) {
  const tag = /^[a-zA-Z][\w-]*/.exec(part);
  if (tag && el.tagName !== tag[0].toUpperCase()) return false;
  const rest = part.slice(tag ? tag[0].length : 0);
  const attrs = [...rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
  const bare = rest.replace(/\[[^\]]*\]/g, '');
  return [...bare.matchAll(/#([\w-]+)/g)].every((x) => el.attrs.id === x[1])
    && [...bare.matchAll(/\.([\w-]+)/g)].every((x) => el.classes().includes(x[1]))
    && attrs.every((x) => el.getAttribute(x[1]) !== null && (x[2] === undefined || el.getAttribute(x[1]) === x[2]));
}

function createDom() {
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
      this.value = this.attrs.value || '';
      this.classList = {
        contains: (c) => this.classes().includes(c),
        add: (...cs) => { this.attrs.class = [...new Set([...this.classes(), ...cs])].join(' '); },
        remove: (...cs) => { this.attrs.class = this.classes().filter((c) => !cs.includes(c)).join(' '); },
        toggle: (c, force) => {
          const on = force === undefined ? !this.classList.contains(c) : Boolean(force);
          this.classList[on ? 'add' : 'remove'](c);
          return on;
        },
      };
    }
    classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get parentElement() { return this.parentNode; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    hasAttribute(n) { return this.getAttribute(n) !== null; }
    removeAttribute(n) { delete this.attrs[n]; }
    detach(node) { if (node.parentNode && node.parentNode.nodes) node.parentNode.nodes = node.parentNode.nodes.filter((n) => n !== node); }
    insertBefore(node, ref) {
      this.detach(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) if (typeof n === 'string') this.nodes.push({ text: n }); else this.appendChild(n); }
    removeChild(node) { this.detach(node); node.parentNode = null; return node; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      this.append(...nodes);
    }
    get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : (n.text ?? n.textContent ?? ''))).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.nodes.push({ text: s }); }
    set innerHTML(html) {
      this.replaceChildren();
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
        if (!/\/\s*$/.test(m[3]) && !/^(input|br|hr|img|col|meta|link)$/i.test(m[2])) stack.push(el);
      }
    }
    matches(selector) {
      return selector.split(',').some((chain) => {
        const parts = chain.trim().split(/\s+(?![^[]*\])/);
        if (!matchesOne(this, parts.pop())) return false;
        for (let c = this.parentNode; c && parts.length; c = c.parentNode) if (matchesOne(c, parts[parts.length - 1])) parts.pop();
        return parts.length === 0;
      });
    }
    closest(selector) { for (let c = this; c; c = c.parentNode) if (c.matches(selector)) return c; return null; }
    contains(node) { for (let c = node; c; c = c.parentNode) if (c === this) return true; return false; }
    querySelectorAll(selector) {
      const out = [];
      const walk = (el) => el.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    focus() { doc.activeElement = this; }
    blur() {}
  }
  const body = new El('body');
  const container = body.appendChild(new El('section'));
  doc = {
    body,
    documentElement: new El('html', { lang: 'en' }),
    activeElement: body,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s),
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, container };
}

/* ---------- one page with its real graph and texts ---------- */

const flush = async () => { for (let i = 0; i < 3; i += 1) await new Promise((r) => { setImmediate(r); }); };

function mount(file, snapshot, { rog = {}, lang = 'en', hidden = false } = {}) {
  const { doc, container } = createDom();
  const win = {
    console,
    document: doc,
    localStorage: { getItem: (k) => (k === 'lang' ? lang : null), setItem() {}, removeItem() {} },
    navigator: { language: 'en' },
    setTimeout: () => 1,
    setInterval: () => 1,
    requestAnimationFrame: () => 1,
    clearTimeout() {},
    clearInterval() {},
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
  };
  win.window = win;
  vm.createContext(win);
  for (const name of ['i18n.js', 'v25-i18n.js', 'v25-graph.js', `v25-page-${file}.js`]) {
    vm.runInContext(fs.readFileSync(path.join(RENDERER, name), 'utf8'), win, { filename: path.join(RENDERER, name) });
  }
  const id = { thermal: 'Thermal', battery: 'Battery', energy: 'Energy' }[file];
  container.hidden = hidden;
  const page = win[`RogV25Page${id}`][`create${id}Page`]({
    document: doc, window: win, container, t: win.t, graph: win.RogV25Graph, snapshot, rog, storage: win.localStorage,
  });

  const attr = `data-v25-${file}`;
  const get = (name) => {
    const el = container.querySelector(`[${attr}="${name}"]`);
    assert.ok(el, `element ${attr}="${name}"`);
    return el;
  };
  const shown = (el) => { for (let n = el; n; n = n.parentNode) if (n.hidden) return false; return true; };
  const value = (name) => get(name).textContent.trim();
  const card = (name) => {
    const found = get(name).closest('.v25-card');
    assert.ok(found, `${name} is in a card`);
    return found;
  };
  // the elements come on the page in this order
  const ordered = (...names) => {
    const all = container.querySelectorAll(`[${attr}]`);
    const at = names.map((name) => all.indexOf(get(name)));
    assert.deepEqual(at, [...at].sort((a, b) => a - b), `order of ${names.join(', ')}`);
  };
  // ... and each in a card of its own
  const inOrder = (...names) => {
    ordered(...names);
    const cards = names.map(card);
    assert.ok(cards.every((c, i) => cards.indexOf(c) === i), `${names.join(', ')}: one card each`);
  };
  const line = (name) => get(name).querySelector('path.v25-graph-line')?.getAttribute('d') ?? '';
  const click = (el) => {
    const event = { type: 'click', target: el, preventDefault() {}, stopPropagation() {} };
    for (let n = el; n; n = n.parentNode) {
      if (typeof n.onclick === 'function') n.onclick(event);
      for (const fn of n.listeners.click || []) fn(event);
    }
  };
  const cardCount = () => container.querySelectorAll('.v25-card').length;
  return { page, win, container, get, shown, value, card, cardCount, ordered, inOrder, line, click };
}

const widthOf = (el) => parseFloat(el.style.width || /(?:^|[;\s])width:\s*([\d.]+)%/.exec(el.getAttribute('style') || '')?.[1]);
const barIn = (el, attr) => {
  const bars = el.querySelectorAll(`[${attr}]`);
  assert.equal(bars.length, 1, `one ${attr}`);
  return bars[0];
};
const points = (d) => d.split(/[ML]/).map((s) => s.trim()).filter(Boolean);
const heights = (d) => new Set(points(d).map((s) => s.split(/[\s,]+/)[1])).size;

/* ---------- Thermal ---------- */

const thermal = (over = {}) => ({
  schema: 1,
  cpu: { package: 69, max: 74, avg: 63, hot90: 0, throttle_count: 0, throttled_now: false },
  gpu: { active: { vendor: 'nvidia', temp: 58 } },
  sys: { disks: [{ block_dev: 'nvme0n1', temp: 52 }] },
  sensors: [{ chip: 'iwlwifi_1', label: 'temp1', temp_c: 47, kind: 'wifi' }],
  ...over,
});

test('Thermal: throttling, hottest and above 90 °C on top, then the sensors, then the graph', async () => {
  const rog = { getThermalGuardian: () => Promise.resolve({ ok: true, active: true, cpuCeiling: 92, gpuCeiling: 83 }) };
  const p = mount('thermal', thermal(), { rog });
  await flush();
  p.inOrder('throttle', 'hottest', 'hot90', 'list', 'graph');
  assert.equal(p.cardCount(), 5, 'no other block');
  assert.match(p.card('throttle').textContent, /throttl/i);
  assert.match(p.card('hottest').textContent, /hottest/i);
  assert.match(p.card('hot90').textContent, /90\s*°C/);
  assert.match(p.card('list').textContent, /sensors/i);
  assert.equal(p.value('hottest'), '74 °C');
  assert.match(p.value('hottest-name'), /CPU/);
  assert.match(p.value('hot90'), /^0(?!\d)/);
  for (const name of ['guard-cpu', 'guard-gpu']) assert.ok(p.card('hot90').contains(p.get(name)), `${name} under "above 90 °C"`);

  p.page.update(thermal({ gpu: { active: { temp: 91 } }, cpu: { ...thermal().cpu, hot90: 2 } }));
  assert.equal(p.value('hottest'), '91 °C');
  assert.match(p.value('hottest-name'), /GPU/);
  assert.match(p.value('hot90'), /^2(?!\d)/);

  p.page.update(null);
  for (const name of ['hottest', 'hot90']) assert.equal(p.value(name), DASH, name);
});

test('Thermal: a bar per sensor, with the hottest core and the average, and the graph says the current numbers', () => {
  const p = mount('thermal', thermal());
  const one = (kind) => {
    const found = p.get('list').querySelectorAll('[data-v25-thermal-row]').filter((r) => r.getAttribute('data-v25-thermal-row') === kind);
    assert.equal(found.length, 1, `one "${kind}" row`);
    return found[0];
  };
  for (const [kind, temp] of [['cpu', 69], ['cpu-max', 74], ['cpu-avg', 63], ['gpu', 58], ['disk', 52], ['sensor', 47]]) {
    assert.match(one(kind).textContent, new RegExp(`${temp}\\s*°C`), kind);
    assert.equal(widthOf(barIn(one(kind), 'data-v25-thermal-bar')), temp, `${kind} bar`);
  }
  const graphText = () => p.card('graph').textContent;
  assert.match(graphText(), /(?<!\d)69\s*°C/);
  assert.match(graphText(), /(?<!\d)58\s*°C/);
  p.page.update(thermal({ cpu: { ...thermal().cpu, package: 77 }, gpu: { active: null } }));
  assert.match(graphText(), /(?<!\d)77\s*°C/);
  assert.doesNotMatch(graphText(), /(?<!\d)58\s*°C/, 'a sleeping GPU keeps no old number');
  const gpuBar = one('gpu').querySelector('[data-v25-thermal-bar]');
  assert.ok(!gpuBar || gpuBar.hidden || !(widthOf(gpuBar) > 0), 'no bar without a reading');
});

/* ---------- Battery ---------- */

const battery = (over = {}) => ({
  schema: 1,
  battery: {
    capacity: 80, status: 'Not charging', watts: 0, on_ac: true, charge_limit: 80, health_percent: 85.8,
    cycle_count: 212, voltage_v: 16.4, energy_now_wh: 61.8, energy_full_wh: 77.2, energy_full_design_wh: 90, ...over,
  },
});

test('Battery: the two graphs and the limit, then charge, state, health, cycles, power and limit', () => {
  const p = mount('battery', battery());
  p.ordered('graph', 'power-graph', 'limit-switch', 'charge', 'state', 'health', 'cycles', 'power', 'limit');
  for (const name of ['graph', 'power-graph']) assert.ok(p.get(name).closest('.v25-card') === null, `${name} sits on the page`);
  assert.equal(p.cardCount(), 1, 'the charge limit is the only card');
  assert.match(p.card('limit-switch').textContent, /charge limit/i);
  assert.ok(p.card('limit-switch').contains(p.get('limit-input')), 'the number field is with the switch');
  assert.match(p.get('power-graph').textContent, /power/i);

  assert.match(p.value('power'), /^0\s*W$/, '0 W is a reading');
  const plugged = p.value('state');
  assert.ok(plugged && plugged !== DASH);
  p.page.update(battery({ on_ac: false, status: 'Discharging', watts: 22.6 }));
  assert.match(p.value('power'), /^22[.,]6\s*W$/);
  assert.ok(p.value('state') !== DASH && p.value('state') !== plugged, 'on battery is another state');
  p.page.update(battery({ on_ac: null, status: null, watts: null }));
  assert.equal(p.value('state'), DASH);
  assert.equal(p.value('power'), DASH);
});

test('Battery: a firmware that reports 0 cycles is called not reliable', () => {
  for (const [lang, words] of [['en', /not reliable/i], ['es', /no es (confiable|fiable)/i]]) {
    const p = mount('battery', battery({ cycle_count: 0 }), { lang });
    const note = p.get('cycles-note');
    assert.ok(p.shown(note), lang);
    assert.match(note.textContent, /firmware[^.]*\b0\b/i, lang);
    assert.match(note.textContent, words, lang);
    for (const cycles of [212, null]) {
      p.page.update(battery({ cycle_count: cycles }));
      const now = p.get('cycles-note');
      assert.ok(!p.shown(now) || !now.textContent.trim(), `${lang}: no note for ${cycles}`);
    }
  }
});

// one value per 5 minutes over the last `seconds`
function history(seconds) {
  // the shape of history_store.query('24h'): 288 buckets of 300 s
  const now = Math.floor(Date.now() / 1000);
  const end = now - (now % 300);
  const t = Array.from({ length: 288 }, (_, i) => end - (287 - i) * 300);
  const series = (a, b) => t.map((ts, i) => (ts >= now - seconds ? (i % 2 ? a : b) : null));
  return { ok: true, bucket_s: 300, t, battery: { pct: series(20, 90), watts: series(5, 60) } };
}

test('Battery: both graphs draw the stored history and say how long it really covers', async () => {
  const calls = [];
  const rogWith = (reply) => ({ historyQuery: (range) => { calls.push(range); return reply(); } });

  const full = mount('battery', battery(), { rog: rogWith(() => Promise.resolve(history(86400))) });
  await flush();
  for (let i = 0; i < 5; i += 1) full.page.update(battery());
  await flush();
  assert.deepEqual(calls, ['24h'], 'asked once per visit, not per tick');
  assert.match(full.get('graph').textContent, /24\s*h/);
  for (const name of ['graph', 'power-graph']) assert.ok(heights(full.line(name)) >= 2, `${name} draws the history`);

  const short = mount('battery', battery(), { rog: rogWith(() => Promise.resolve(history(3 * 3600))) });
  await flush();
  assert.doesNotMatch(short.get('graph').textContent, /24\s*h/);
  assert.match(short.get('graph').textContent, /(?<![\d.,])[23]([.,]\d)?\s*h|(?<!\d)1[78]\d\s*min/, 'about 3 hours');

  const none = mount('battery', battery(), { rog: rogWith(() => Promise.reject(new Error('no history'))) });
  await flush();
  for (let i = 0; i < 3; i += 1) none.page.update(battery({ capacity: 80 - i }));
  assert.ok(none.line('graph'), 'without history the readings of this visit are drawn');
  assert.doesNotMatch(none.get('graph').textContent, /24\s*h/);

  calls.length = 0;
  const off = mount('battery', battery(), { hidden: true, rog: rogWith(() => Promise.resolve(history(86400))) });
  off.page.update(battery());
  assert.deepEqual(calls, [], 'nothing is read off screen');
  off.container.hidden = false;
  off.page.update(battery(), { push: false });
  assert.deepEqual(calls, ['24h'], 'opened later, it reads then');
  await flush();
  assert.match(off.get('graph').textContent, /24\s*h/);
});

test('Battery: the charge limit has a switch and a bar that follow what is read back', async () => {
  const asked = [];
  const rog = { setBatteryLimit: (value) => { asked.push(value); return Promise.resolve({ ok: true }); } };
  const p = mount('battery', battery(), { rog });
  const toggle = p.get('limit-switch');
  assert.equal(toggle.tagName, 'BUTTON');
  assert.equal(toggle.getAttribute('role'), 'switch');
  assert.equal(toggle.getAttribute('aria-checked'), 'true');
  assert.match(p.card('limit-switch').textContent, /80\s*%/);
  assert.equal(widthOf(p.get('limit-bar')), 80);

  p.click(toggle);
  await flush();
  assert.deepEqual(asked, [100]);
  p.page.update(battery({ charge_limit: 100 }));
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(widthOf(p.get('limit-bar')), 100);
  p.click(toggle);
  await flush();
  assert.deepEqual(asked, [100, 80]);
  assert.equal(toggle.getAttribute('aria-checked'), 'false', 'on only once the limit is read back');

  p.page.update(battery({ charge_limit: null }));
  assert.ok(!p.shown(toggle) || toggle.disabled, 'no switch without a limit');
});

/* ---------- Power ---------- */

const proc = (pid, name, cpu) => ({ pid, name, cpu, cpu_core: cpu * 20, mem_mb: 100 });
const energy = (over = {}) => ({
  schema: 1,
  rapl_available: true,
  cpu_watts: 40,
  asus_profile: 'performance',
  ppd_profile: 'performance',
  gpu: { active: { vendor: 'nvidia', power: 20 } },
  battery: { capacity: 80, status: 'Charging', watts: 22, on_ac: true },
  procs: [],
  ...over,
});

test('Power: profile, source, whole computer and CPU + GPU on top, then ten minutes of power', () => {
  const p = mount('energy', energy());
  p.inOrder('profile', 'source', 'total', 'cpu-watts', 'graph', 'procs');
  assert.equal(p.cardCount(), 6, 'no other block');
  assert.ok(p.card('source').contains(p.get('battery')), 'the battery flow is under the source');
  assert.ok(p.card('cpu-watts').contains(p.get('gpu-watts')), 'CPU + GPU is one figure');
  assert.match(p.card('profile').textContent, /profile/i);
  assert.match(p.card('source').textContent, /source/i);
  assert.match(p.card('total').textContent, /computer/i);
  const onCharger = p.value('source');
  assert.ok(onCharger && onCharger !== DASH);
  p.page.update(energy({ battery: { capacity: 80, status: 'Discharging', watts: 31, on_ac: false } }));
  assert.ok(p.value('source') !== DASH && p.value('source') !== onCharger);
  p.page.update(energy({ battery: null }));
  assert.equal(p.value('source'), DASH);

  assert.match(p.card('graph').textContent, /(?<!\d)10\s*min/i);
  for (let i = 0; i < 700; i += 1) p.page.update(energy({ cpu_watts: 20 + (i % 9) }));
  assert.equal(points(p.line('graph')).length, 600, 'the graph holds the ten minutes it names, no more');
});

test('Power: the processes with the highest estimated demand, named as an estimate', () => {
  const procs = [proc(3, 'zz-idle', 0.2), proc(1, 'zz-game', 60), proc(2, '<img src=x>', 20)];
  const p = mount('energy', energy({ procs }));
  assert.match(p.card('procs').textContent, /estimat/i);
  const rows = () => p.get('procs').querySelectorAll('[data-v25-energy-proc]');
  const names = () => rows().map((r) => ['zz-game', '<img src=x>', 'zz-idle'].find((n) => r.textContent.includes(n)));
  assert.deepEqual(names(), ['zz-game', '<img src=x>', 'zz-idle']);
  assert.equal(p.get('procs').querySelectorAll('img').length, 0, 'a name is text, never markup');

  const watts = rows().map((r) => parseFloat(/([\d.,]+)\s*W/.exec(r.textContent)?.[1].replace(',', '.')));
  assert.ok(watts[0] > watts[1] && watts[1] >= watts[2], `estimates ${watts}`);
  assert.ok(watts[0] <= 60, 'no process is estimated above what CPU and GPU draw');
  const bars = rows().map((r) => widthOf(barIn(r, 'data-v25-energy-bar')));
  assert.ok(bars[0] > bars[1] && bars[1] > bars[2], `bars ${bars}`);
  const level = (row, name) => row.textContent.replace(name, '').replace(/[\d.,]+\s*(W|%)|[≈~—\s]/g, '');
  assert.ok(level(rows()[0], 'zz-game') && level(rows()[2], 'zz-idle'), 'each row says its level in words');
  assert.notEqual(level(rows()[0], 'zz-game'), level(rows()[2], 'zz-idle'));

  p.page.update(energy({ procs, rapl_available: false, cpu_watts: null }));
  assert.equal(rows().length, 3, 'the list stays without CPU power');
  for (const row of rows()) assert.doesNotMatch(row.textContent, /\d\s*W\b/, 'no watts that cannot be estimated');
  p.page.update(energy({ procs: [] }));
  assert.equal(rows().length, 0);
});
