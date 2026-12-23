'use strict';
// v25 Thermal page: what it shows, what it never claims, and how it lives and dies.
//
// Interface exercised here (desktop/renderer/v25-page-thermal.js):
//   module.exports and window.RogV25PageThermal: { extractThermalModel, createThermalPage }
//   extractThermalModel(snapshot) -> { cpuC, gpuC, disks, sensors, throttling, throttleCount }
//       cpuC is cpu.package, else cpu.max, else cpu.avg (as in Summary); gpuC is
//       gpu.active.temp; disks is [{ name, tempC }], one per sys.disks block_dev ([] if none);
//       sensors is [{ chip, label, kind, tempC }], or null when the snapshot has no sensor list;
//       throttling is cpu.throttled_now and throttleCount is cpu.throttle_count. Both are null
//       when the count is null: the backend then sends throttled_now false without a reading.
//       Temperatures are numbers as they come, or null.
//   createThermalPage({ document, window, container, t, graph, shell, snapshot, rog, storage })
//       -> { update(snapshot, { push }), refreshLabels(), destroy() }
//   Elements found by data-v25-thermal="...". A throttle or ceiling element holds only its value.
//       list            the temperature rows. Each row has data-v25-thermal-row:
//                       "cpu"    exactly one, always there
//                       "gpu"    exactly one, always there (a sleeping graphics chip shows "—")
//                       "disk"   one per block_dev, named by it
//                       "sensor" rows of snapshot.sensors. wifi, board and other sensors are
//                                always listed, "other" ones showing their chip name. cpu, gpu and
//                                disk sensors may be left out when the cpu, gpu or disk rows already
//                                give that reading.
//                       A row holds its name and "69 °C" (rounded) or "—".
//                       A snapshot without a sensor list puts a "—" in the list for it. Before
//                       the first snapshot there are no "disk" or "sensor" rows.
//       throttle        whether the CPU is throttling now, in words, or "—"
//       throttle-count  how many times since startup, or "—"
//       guard-cpu       the guardian's CPU ceiling, "92 °C", or "—"
//       guard-gpu       the guardian's graphics ceiling, "83 °C", or "—"
//       notice          hidden or empty, except "No data" after update(null) and "No sensors found"
//                       for a snapshot without a single temperature. Before the first snapshot the
//                       page is loading: dashes and no notice.
//   Ceilings come from rog.getThermalGuardian() and are shown only while it answers
//   { ok: true, active: true }: its ceilings are defaults when the guardian is not running.
//   It is the only call the page makes. It is made once each time the page comes on screen
//   (container.hidden false, seen at creation or in update()), never while hidden and never once
//   per tick.
//   The CPU and graphics temperatures are drawn with controllers made by the graph passed in
//   (graph.createGraphController). One update() is one sample, also while the page is hidden;
//   900 samples (15 minutes) are kept.
//   Language changes reach the page through refreshLabels(), so it does not subscribe to
//   i18n.onChange.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-thermal.js');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));
const Summary = require(path.join(RENDERER_DIR, 'v25-summary.js'));

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const SLOTS = ['list', 'throttle', 'throttle-count', 'guard-cpu', 'guard-gpu'];
const DASH = '—';

/* ---- fake DOM (parses innerHTML, supports simple and descendant selectors) ---- */

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);

function decodeEntities(str) {
  return String(str)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([\w:-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(raw))) attrs[m[1]] = m[2] !== undefined ? decodeEntities(m[2]) : '';
  return attrs;
}

function createFakeDom(addListener, removeListener) {
  let doc;

  class TextNode {
    constructor(text) {
      this.nodeType = 3;
      this.parentNode = null;
      this._text = String(text ?? '');
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ''); }
  }

  class FakeElement {
    constructor(tag, attrs = {}) {
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.childNodes = [];
      this.parentNode = null;
      const self = this;
      const style = {
        setProperty(k, v) { this[k] = String(v); },
        removeProperty(k) { delete this[k]; },
      };
      this.style = style;
      this.classList = {
        contains: (c) => self._classes().includes(c),
        add: (...cs) => { self.className = [...new Set([...self._classes(), ...cs])].join(' '); },
        remove: (...cs) => { self.className = self._classes().filter((c) => !cs.includes(c)).join(' '); },
        toggle: (c, force) => {
          const on = force === undefined ? !self._classes().includes(c) : Boolean(force);
          if (on) self.classList.add(c); else self.classList.remove(c);
          return on;
        },
      };
      this.dataset = new Proxy({}, {
        get: (_, k) => self.attrs[`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`],
        set: (_, k, v) => { self.attrs[`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`] = String(v); return true; },
      });
    }

    get ownerDocument() { return doc; }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get className() { return this.attrs.class || ''; }
    set className(v) { if (v) this.attrs.class = String(v); else delete this.attrs.class; }
    get hidden() { return Object.prototype.hasOwnProperty.call(this.attrs, 'hidden'); }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    _classes() { return this.className.split(/\s+/).filter(Boolean); }
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
    setAttribute(name, val) { this.attrs[name] = String(val); }
    removeAttribute(name) { delete this.attrs[name]; }
    addEventListener(type, fn) { addListener(this, type, fn); }
    removeEventListener(type, fn) { removeListener(this, type, fn); }

    appendChild(node) {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.childNodes.push(node);
      return node;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'object' ? n : new TextNode(n)); }
    removeChild(node) {
      this.childNodes = this.childNodes.filter((n) => n !== node);
      node.parentNode = null;
      return node;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true;
      return false;
    }
    replaceChildren(...nodes) {
      for (const n of this.childNodes) n.parentNode = null;
      this.childNodes = [];
      this._html = '';
      this.append(...nodes);
    }

    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) {
      this.replaceChildren();
      const s = String(v ?? '');
      if (s) this.appendChild(new TextNode(s));
    }

    get innerHTML() { return this._html || ''; }
    set innerHTML(html) {
      this.replaceChildren();
      this._html = String(html || '');
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(this._html))) {
        if (m[4] !== undefined) {
          stack[stack.length - 1].appendChild(new TextNode(decodeEntities(m[4])));
        } else if (m[1]) {
          if (stack.length > 1) stack.pop();
        } else {
          const raw = m[3].trim();
          const selfClosing = raw.endsWith('/') || VOID_TAGS.has(m[2].toLowerCase());
          const el = new FakeElement(m[2], parseAttrs(raw.replace(/\/$/, '')));
          stack[stack.length - 1].appendChild(el);
          if (!selfClosing) stack.push(el);
        }
      }
    }

    _matchesSimple(part) {
      const attrRe = /\[([\w-]+)(?:="([^"]*)")?\]/g;
      let m;
      while ((m = attrRe.exec(part))) {
        const val = this.getAttribute(m[1]);
        if (m[2] !== undefined ? val !== m[2] : val === null) return false;
      }
      let rest = part.replace(attrRe, '');
      for (const id of rest.matchAll(/#([\w-]+)/g)) if (this.getAttribute('id') !== id[1]) return false;
      for (const cm of rest.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(cm[1])) return false;
      rest = rest.replace(/[.#][\w-]+/g, '');
      return !rest || rest === '*' || this.tagName === rest.toUpperCase();
    }

    _matches(selector) {
      return selector.split(',').some((single) => {
        const parts = single.trim().split(/\s+/);
        if (!this._matchesSimple(parts.pop())) return false;
        let node = this.parentNode;
        while (parts.length && node) {
          if (node._matchesSimple(parts[parts.length - 1])) parts.pop();
          node = node.parentNode;
        }
        return parts.length === 0;
      });
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child._matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  const html = new FakeElement('html');
  const body = html.appendChild(new FakeElement('body'));
  const container = body.appendChild(new FakeElement('section', { id: 'page-thermal' }));
  doc = {
    documentElement: html,
    body,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    createTextNode: (text) => new TextNode(text),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    addEventListener: (type, fn) => addListener(doc, type, fn),
    removeEventListener: (type, fn) => removeListener(doc, type, fn),
  };
  return { doc, container };
}

/* ---- browser-like environment with fake timers ---- */

function createEnv(lang = 'en') {
  const listeners = [];
  const addListener = (target, type, fn) => { listeners.push({ target, type, fn }); };
  const removeListener = (target, type, fn) => {
    const i = listeners.findIndex((l) => l.target === target && l.type === type && l.fn === fn);
    if (i >= 0) listeners.splice(i, 1);
  };
  const timers = new Set();
  let nextTimer = 0;
  const addTimer = () => { nextTimer += 1; timers.add(nextTimer); return nextTimer; };
  const dropTimer = (id) => { timers.delete(id); };
  const { doc, container } = createFakeDom(addListener, removeListener);
  const win = {
    console,
    document: doc,
    localStorage: { getItem: (k) => (k === 'lang' ? lang : null), setItem() {}, removeItem() {} },
    navigator: { language: 'en' },
    setTimeout: addTimer,
    setInterval: addTimer,
    requestAnimationFrame: addTimer,
    clearTimeout: dropTimer,
    clearInterval: dropTimer,
    cancelAnimationFrame: dropTimer,
  };
  win.addEventListener = (type, fn) => addListener(win, type, fn);
  win.removeEventListener = (type, fn) => removeListener(win, type, fn);
  win.window = win;
  vm.createContext(win);
  const load = (file) => vm.runInContext(fs.readFileSync(file, 'utf8'), win, { filename: pathToFileURL(file).href });
  for (const name of ['i18n.js', 'v25-i18n.js', 'v25-graph.js']) load(path.join(RENDERER_DIR, name));
  // i18n.onChange has no unsubscribe: any subscription outlives the page
  const onChange = win.i18n.onChange;
  win.i18n.onChange = (fn) => { addListener(win.i18n, 'onChange', fn); onChange(fn); };
  return { win, doc, container, load, listeners, timers };
}

function loadPageModule(env) {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-thermal.js must exist');
  env.load(PAGE_PATH);
  assert.ok(env.win.RogV25PageThermal, 'window.RogV25PageThermal');
  return env.win.RogV25PageThermal;
}

const GUARD_ON = {
  ok: true, active: true, enabled: true, scriptExists: true, cpuCeiling: 92, gpuCeiling: 83,
  ceiling: 83, mode: 'protection', dry: false, status: 'active', lastDecision: null,
};

const flush = () => new Promise((resolve) => { setImmediate(resolve); });

function mount(snapshot, { lang = 'en', reply = () => Promise.resolve(GUARD_ON), rog, hidden = false } = {}) {
  const env = createEnv(lang);
  const api = loadPageModule(env);
  const controllers = [];
  const real = env.win.RogV25Graph;
  const graph = {
    ...real,
    createGraphController(el, opts) {
      const ctrl = real.createGraphController(el, opts);
      const rec = { destroyed: false };
      controllers.push(rec);
      return { ...ctrl, destroy() { rec.destroyed = true; ctrl.destroy(); } };
    },
  };
  const rogCalls = [];
  const fakeRog = new Proxy({}, {
    get: (_, name) => (typeof name !== 'string' || name === 'then' ? undefined : () => {
      rogCalls.push(name);
      return name === 'getThermalGuardian' ? reply() : Promise.resolve(null);
    }),
  });
  env.container.hidden = hidden;
  const page = api.createThermalPage({
    document: env.doc,
    window: env.win,
    container: env.container,
    t: env.win.t,
    graph,
    shell: Shell,
    snapshot,
    rog: rog === undefined ? fakeRog : rog,
    storage: env.win.localStorage,
  });

  const slot = (name) => env.container.querySelector(`[data-v25-thermal="${name}"]`);
  const value = (name) => {
    const el = slot(name);
    assert.ok(el, `element data-v25-thermal="${name}"`);
    return el.textContent.trim();
  };
  const notice = () => {
    const el = slot('notice');
    for (let n = el; n; n = n.parentNode) if (n.hidden) return '';
    return el ? el.textContent.trim() : '';
  };
  const rowNodes = (kind) => {
    const list = slot('list');
    assert.ok(list, 'element data-v25-thermal="list"');
    return Array.from(list.querySelectorAll(kind ? `[data-v25-thermal-row="${kind}"]` : '[data-v25-thermal-row]'))
      .filter((el) => !el.hidden);
  };
  const rows = (kind) => rowNodes(kind).map((el) => el.textContent.trim());
  const row = (kind) => {
    const found = rows(kind);
    assert.equal(found.length, 1, `exactly one "${kind}" row`);
    return found[0];
  };
  const sensorRow = (temp) => {
    const found = rows('sensor').filter((text) => deg(temp).test(text));
    assert.equal(found.length, 1, `one sensor row at ${temp} °C`);
    return found[0];
  };
  const lines = () => env.container.querySelectorAll('.v25-graph-line, .v25-graph-line2')
    .map((p) => p.getAttribute('d'))
    .filter(Boolean);
  const guardCalls = () => rogCalls.filter((n) => n === 'getThermalGuardian').length;
  const texts = () => {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) { if (child.textContent.trim()) out.push(child.textContent.trim()); }
        else walk(child);
      }
    };
    walk(env.container);
    return out;
  };
  return { ...env, page, controllers, rogCalls, guardCalls, slot, value, notice, rowNodes, rows, row, sensorRow, lines, texts };
}

/* ---- snapshots (shape of the live JSON) ---- */

const SENSORS = [
  { chip: 'coretemp', label: 'Package id 0', temp_c: 69, kind: 'cpu' },
  { chip: 'nvme', label: 'Composite', temp_c: 51.85, kind: 'disk' },
  { chip: 'iwlwifi_1', label: 'temp1', temp_c: 47, kind: 'wifi' },
  { chip: 'acpitz', label: 'temp1', temp_c: 45, kind: 'board' },
  { chip: 'spd5118', label: 'temp1', temp_c: 39, kind: 'other' },
];

const DISKS = [
  { mount: '/mnt/a', label: 'data', block_dev: 'nvme0n1', temp: 51.85 },
  { mount: '/mnt/b', label: 'games', block_dev: 'nvme1n1', temp: 56 },
];

const CPU = { package: 69, max: 72, avg: 63, throttle_count: 0, throttled_now: false };
const GPU = { mode: 'Hybrid', active: { vendor: 'nvidia', name: 'Test GPU', temp: 58 } };

function snap(over = {}) {
  return { schema: 1, cpu: CPU, gpu: GPU, sys: { disks: DISKS }, sensors: SENSORS, ...over };
}

// no temperature anywhere
const BARE = { cpu: { throttle_count: null, throttled_now: false }, gpu: { active: null }, sys: { disks: [] }, sensors: [] };

function deg(n) { return new RegExp(`(?<![\\d.,])${n}\\s*°C`); }
const onlyDeg = (n) => new RegExp(`^${n}\\s*°C$`);
const noJunk = (text) => assert.doesNotMatch(text, /NaN|undefined|null|Infinity|\[object/);
const vertices = (d) => (d.match(/[ML]/g) || []).length;
const heights = (d) => new Set(d.split(/[ML]/).filter((s) => s.trim()).map((s) => s.trim().split(/\s+/)[1])).size;

/* ---- module and model ---- */

test('thermal page module is exported for Node and for the browser', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-thermal.js must exist');
  const node = require(PAGE_PATH);
  const browser = loadPageModule(createEnv());
  for (const api of [node, browser]) {
    assert.equal(typeof api.extractThermalModel, 'function');
    assert.equal(typeof api.createThermalPage, 'function');
  }
});

test('thermal model reads every temperature source and leaves missing values null', () => {
  const { extractThermalModel } = loadPageModule(createEnv());
  const plain = (s) => JSON.parse(JSON.stringify(extractThermalModel(s)));
  const m = plain(snap({ cpu: { ...CPU, throttle_count: 12, throttled_now: true } }));
  assert.equal(m.cpuC, 69);
  assert.equal(m.gpuC, 58);
  assert.deepEqual(m.disks, [{ name: 'nvme0n1', tempC: 51.85 }, { name: 'nvme1n1', tempC: 56 }]);
  assert.deepEqual(m.sensors, SENSORS.map((s) => ({ chip: s.chip, label: s.label, kind: s.kind, tempC: s.temp_c })));
  assert.equal(m.throttling, true);
  assert.equal(m.throttleCount, 12);

  assert.equal(plain(snap({ cpu: { package: null, max: 72, avg: 63 } })).cpuC, 72);
  assert.equal(plain(snap({ cpu: { avg: 63 } })).cpuC, 63);
  assert.deepEqual(plain(snap({ sensors: [] })).sensors, []);
  assert.equal(plain(snap({ cpu: CPU })).throttling, false);
  assert.equal(plain(snap({ cpu: CPU })).throttleCount, 0);
  const unknown = plain(snap({ cpu: { throttle_count: null, throttled_now: false } }));
  assert.equal(unknown.throttling, null, 'no counter, no claim');
  assert.equal(unknown.throttleCount, null);

  for (const empty of [null, undefined, {}, { cpu: null, gpu: { active: null }, sys: null, sensors: null }]) {
    const e = plain(empty);
    for (const key of ['cpuC', 'gpuC', 'sensors', 'throttling', 'throttleCount']) {
      assert.equal(e[key], null, `${key} of ${JSON.stringify(empty)}`);
    }
    assert.deepEqual(e.disks, []);
  }
});

/* ---- temperatures ---- */

test('CPU, graphics, disks and the other sensors are listed with their temperatures', () => {
  const p = mount(snap());
  assert.match(p.row('cpu'), deg(69));
  assert.match(p.row('cpu'), /CPU/);
  assert.match(p.row('gpu'), deg(58));
  assert.match(p.row('gpu'), /GPU/);
  const disks = p.rows('disk');
  assert.equal(disks.length, 2);
  assert.match(disks[0], /nvme0n1/);
  assert.match(disks[0], deg(52));
  assert.match(disks[1], /nvme1n1/);
  assert.match(disks[1], deg(56));
  assert.match(p.sensorRow(47), /wi-?fi|와이파이/i, 'the wireless card is named in plain words');
  assert.doesNotMatch(p.sensorRow(45).replace(/acpitz|temp1|45\s*°C/g, ''), /^[^\p{L}]*$/u, 'the board sensor has a name');
  assert.match(p.sensorRow(39), /spd5118/);
  assert.equal(p.notice(), '');
  noJunk(p.container.textContent);
});

test('one disk with several mounts is one row', () => {
  const p = mount(snap({ sys: { disks: [DISKS[0], { ...DISKS[0], mount: '/mnt/c', label: 'more' }] } }));
  assert.equal(p.rows('disk').length, 1);
});

test('sensors of one kind can be told apart', () => {
  const two = [
    { chip: 'acpitz', label: 'temp1', temp_c: 45, kind: 'board' },
    { chip: 'acpitz', label: 'temp2', temp_c: 43, kind: 'board' },
  ];
  const p = mount(snap({ sensors: two }));
  assert.notEqual(p.sensorRow(45).replace(deg(45), ''), p.sensorRow(43).replace(deg(43), ''));
});

test('a sensor stays listed when no other row gives its reading', () => {
  const p = mount(snap({ cpu: {}, sys: { disks: [] } }));
  assert.match(p.row('cpu'), /—/);
  assert.match(p.sensorRow(69), /\S/);
  assert.match(p.sensorRow(52), /\S/);
});

test('a sleeping or silent graphics chip keeps its row with a dash, never 0', () => {
  const p = mount(snap({ gpu: { mode: 'Hybrid', active: null }, sensors: [] }));
  const dash = () => {
    assert.match(p.row('gpu'), /—/);
    assert.doesNotMatch(p.row('gpu'), /°C/);
    assert.match(p.row('cpu'), deg(69), 'the rest stays live');
    assert.equal(p.notice(), '');
  };
  dash();
  for (const gpu of [{ active: { vendor: 'amd', temp: null } }, undefined, null]) {
    p.page.update(snap({ gpu, sensors: [] }));
    dash();
  }
});

test('a disk or a CPU without a reading shows a dash', () => {
  const p = mount(snap({ cpu: { package: null, max: null, avg: null }, sys: { disks: [{ block_dev: 'sda', temp: null }] } }));
  for (const text of [p.row('cpu'), p.row('disk')]) {
    assert.match(text, /—/);
    assert.doesNotMatch(text, /°C/);
  }
});

test('names from the machine are shown as text, never as markup', () => {
  const p = mount(snap({
    sys: { disks: [{ block_dev: '<b>sda</b>', temp: 30 }] },
    sensors: [{ chip: '<img src=x>', label: '"a" & <i>b</i>', temp_c: 39, kind: 'other' }],
  }));
  assert.equal(p.container.querySelectorAll('img, b, i').length, 0);
  assert.ok(p.sensorRow(39).includes('<img src=x>'));
  assert.ok(p.row('disk').includes('<b>sda</b>'));
});

/* ---- states ---- */

test('before the first snapshot the page shows dashes and claims nothing', () => {
  const p = mount(undefined, { reply: () => new Promise(() => {}) });
  const loading = () => {
    for (const name of ['throttle', 'throttle-count', 'guard-cpu', 'guard-gpu']) assert.equal(p.value(name), DASH, name);
    assert.match(p.row('cpu'), /—/);
    assert.match(p.row('gpu'), /—/);
    assert.equal(p.rows('disk').length + p.rows('sensor').length, 0);
    assert.doesNotMatch(p.value('list'), /°C/);
    assert.doesNotMatch(p.container.textContent, /no data|no sensors/i);
    assert.equal(p.notice(), '');
    assert.equal(p.lines().length, 0);
    noJunk(p.container.textContent);
  };
  loading();
  p.page.refreshLabels();
  loading();
});

test('losing the data says "No data" and leaves no old reading on screen', () => {
  const p = mount(snap());
  p.page.update(snap());
  p.page.update(null);
  assert.match(p.notice(), /no data/i);
  assert.doesNotMatch(p.value('list'), /\d\s*°C/);
  assert.equal(p.value('throttle'), DASH);
  assert.equal(p.value('throttle-count'), DASH);
  noJunk(p.container.textContent);

  p.page.update(snap());
  assert.equal(p.notice(), '');
  assert.match(p.row('cpu'), deg(69));
});

test('a machine without a single temperature says "No sensors found"', () => {
  const p = mount(BARE);
  assert.match(p.notice(), /no sensors found/i);
  p.page.update(snap({ sensors: [] }));
  assert.equal(p.notice(), '', 'no extra sensors is not an empty page');
  p.page.update(BARE);
  assert.match(p.notice(), /no sensors found/i);
  p.page.update({ ...BARE, sensors: [SENSORS[2]] });
  assert.equal(p.notice(), '', 'one sensor is enough');
});

test('a snapshot without a sensor list shows a dash for it, and the rest', () => {
  const p = mount(snap({ sensors: undefined }));
  assert.match(p.row('cpu'), deg(69));
  assert.equal(p.rows('sensor').filter((t) => !/—/.test(t) || /°C/.test(t)).length, 0);
  assert.match(p.value('list'), /—/);
});

test('the demo snapshot renders cleanly', () => {
  const fx = Summary.buildDemoFixture();
  const p = mount(fx.snapshots[fx.snapshots.length - 1]);
  assert.match(p.row('cpu'), /\d\s*°C/);
  assert.match(p.row('gpu'), /\d\s*°C/);
  noJunk(p.container.textContent);
});

/* ---- throttling ---- */

test('throttling says whether it happens now and how often', () => {
  const p = mount(snap());
  const calm = p.value('throttle');
  assert.ok(calm && calm !== DASH);
  assert.equal(p.value('throttle-count'), '0', 'zero events is a reading');
  p.page.update(snap({ cpu: { ...CPU, throttle_count: 12, throttled_now: true } }));
  assert.notEqual(p.value('throttle'), calm);
  assert.notEqual(p.value('throttle'), DASH);
  assert.equal(p.value('throttle-count'), '12');
  for (const cpu of [{ package: 69, throttle_count: null, throttled_now: false }, {}, null]) {
    p.page.update(snap({ cpu }));
    assert.equal(p.value('throttle'), DASH, `cpu=${JSON.stringify(cpu)}`);
    assert.equal(p.value('throttle-count'), DASH, `cpu=${JSON.stringify(cpu)}`);
  }
});

/* ---- guardian ceiling ---- */

test('the ceilings of a running guardian are shown and survive the ticks', async () => {
  const p = mount(snap());
  p.page.update(snap());
  await flush();
  assert.match(p.value('guard-cpu'), onlyDeg(92));
  assert.match(p.value('guard-gpu'), onlyDeg(83));
  p.page.update(snap());
  p.page.update(null);
  p.page.update(snap());
  assert.match(p.value('guard-cpu'), onlyDeg(92));
  assert.match(p.value('guard-gpu'), onlyDeg(83));
});

test('no ceiling is claimed when the guardian is off or cannot be asked', async () => {
  const cases = {
    'not running': { reply: () => Promise.resolve({ ...GUARD_ON, active: false, status: 'inactive' }) },
    'refused': { reply: () => Promise.resolve({ ok: false, err: 'no', active: true, cpuCeiling: 92, gpuCeiling: 83 }) },
    'empty reply': { reply: () => Promise.resolve(null) },
    'rejected': { reply: () => Promise.reject(new Error('boom')) },
    'no such call': { rog: {} },
    'no bridge': { rog: null },
  };
  for (const [name, opts] of Object.entries(cases)) {
    const p = mount(snap(), opts);
    p.page.update(snap());
    await flush();
    p.page.update(snap());
    assert.equal(p.value('guard-cpu'), DASH, name);
    assert.equal(p.value('guard-gpu'), DASH, name);
    assert.match(p.row('cpu'), deg(69), `${name}: the rest stays live`);
    noJunk(p.container.textContent);
  }
});

test('the guardian is asked once each time the page comes on screen, never while hidden', async () => {
  let ceiling = 92;
  const p = mount(snap(), { hidden: true, reply: () => Promise.resolve({ ...GUARD_ON, cpuCeiling: ceiling }) });
  for (let i = 0; i < 5; i += 1) p.page.update(snap());
  p.page.refreshLabels();
  await flush();
  assert.deepEqual(p.rogCalls, [], 'a hidden page starts no calls');

  p.container.hidden = false;
  for (let i = 0; i < 100; i += 1) p.page.update(snap()); // the reply is still pending
  await flush();
  for (let i = 0; i < 100; i += 1) p.page.update(snap());
  p.page.refreshLabels();
  assert.equal(p.guardCalls(), 1);
  assert.match(p.value('guard-cpu'), onlyDeg(92));

  ceiling = 95;
  p.container.hidden = true;
  p.page.update(snap());
  assert.equal(p.guardCalls(), 1);
  p.container.hidden = false;
  p.page.update(snap());
  p.page.update(snap());
  await flush();
  assert.equal(p.guardCalls(), 2);
  assert.match(p.value('guard-cpu'), onlyDeg(95));
  assert.deepEqual(p.rogCalls.filter((n) => n !== 'getThermalGuardian'), [], 'nothing else is called');
});

/* ---- graph ---- */

test('the graph draws CPU and graphics temperatures and leaves gaps for missing readings', () => {
  const feed = (over) => {
    const p = mount(undefined);
    for (let i = 0; i < 3; i += 1) p.page.update(snap(over));
    return p;
  };
  assert.equal(feed({}).lines().length, 2, 'one series for the CPU and one for the graphics chip');
  assert.equal(feed({ gpu: { active: null } }).lines().length, 1);
  assert.equal(feed({ cpu: {} }).lines().length, 1);
  assert.equal(feed({ cpu: {}, gpu: { active: null } }).lines().length, 0);

  const p = feed({});
  const before = Array.from(p.lines());
  p.page.update(snap({ cpu: { ...CPU, package: 90 } }), { push: false });
  assert.deepEqual(Array.from(p.lines()), before, 'push: false adds no sample');
  p.page.update(snap({ cpu: { ...CPU, package: 90 } }));
  assert.notDeepEqual(Array.from(p.lines()), before, 'a new sample moves the graph');
});

test('a hidden page keeps collecting the graph', () => {
  const p = mount(undefined, { hidden: true });
  for (let i = 0; i < 5; i += 1) p.page.update(snap({ gpu: { active: null } }));
  p.container.hidden = false;
  p.page.update(snap({ gpu: { active: null } }));
  assert.equal(vertices(p.lines()[0]), 6);
});

test('the graph holds 15 minutes of samples', () => {
  const at = (c) => snap({ cpu: { ...CPU, package: c }, gpu: { active: null } });
  const p = mount(undefined);
  p.page.update(at(90));
  for (let i = 0; i < 899; i += 1) p.page.update(at(40));
  assert.equal(p.lines().length, 1);
  assert.equal(vertices(p.lines()[0]), 900);
  assert.equal(heights(p.lines()[0]), 2, 'the oldest sample is still there after 15 minutes');
  p.page.update(at(40));
  assert.equal(vertices(p.lines()[0]), 900);
  assert.equal(heights(p.lines()[0]), 1, 'and gone one second later');
});

test('the graph is labelled with 15 minutes, never with an hour', () => {
  const hour = {
    en: /\bhour/i, es: /\bhora/i, fr: /\bheure/i, it: /ultima ora|un['’]ora|\b1\s*ora\b|\bore\b/i, pt: /\bhora/i,
    zh: /小时|小時/, ja: /1\s*時間/, ko: /(1|한)\s*시간/,
  };
  for (const lang of LANGS) {
    const text = mount(snap(), { lang }).container.textContent;
    assert.match(text, /15.{0,14}?(min|分|분)/i, `15 minutes in ${lang}`);
    assert.doesNotMatch(text, hour[lang], `no hour in ${lang}`);
  }
});

/* ---- languages and copy ---- */

test('every text the page registers exists in the 8 languages', () => {
  const before = new Set(Object.keys(createEnv().win.i18n.dump()));
  const p = mount(snap());
  const dict = p.win.i18n.dump();
  const added = Object.keys(dict).filter((k) => !before.has(k));
  assert.ok(added.length > 0, 'the module registers its own texts');
  const vars = (s) => (s.match(/\{\w+\}/g) || []).sort().join(',');
  for (const key of added) {
    for (const lang of LANGS) {
      assert.ok(typeof dict[key][lang] === 'string' && dict[key][lang].trim(), `${key} in ${lang}`);
      assert.equal(vars(dict[key][lang]), vars(dict[key].en), `${key} placeholders in ${lang}`);
    }
  }
});

test('title, throttling and both notices are translated in the 8 languages', () => {
  const seen = {};
  for (const lang of LANGS) {
    const p = mount(snap({ cpu: { ...CPU, throttle_count: 3, throttled_now: true } }), { lang });
    const h1 = p.container.querySelector('h1');
    assert.ok(h1, 'the page has a heading');
    const hot = p.value('throttle');
    const board = p.sensorRow(45);
    for (const text of p.texts()) {
      assert.doesNotMatch(text, /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, `raw key on screen in ${lang}`);
    }
    const title = h1.textContent.trim();
    p.page.update(null);
    const noData = p.notice();
    p.page.update(BARE);
    seen[lang] = { title, hot, noData, empty: p.notice() };
    for (const [name, text] of Object.entries(seen[lang])) assert.ok(text && text !== DASH, `${name} in ${lang}`);
    assert.ok(board, `board sensor in ${lang}`);
  }
  for (const lang of LANGS.slice(1)) {
    for (const name of ['title', 'hot', 'noData', 'empty']) {
      assert.notEqual(seen[lang][name], seen.en[name], `${name} is not left in English for ${lang}`);
    }
  }
});

test('refreshLabels switches language in place', async () => {
  for (const snapshot of [snap(), BARE]) {
    const p = mount(snapshot);
    p.page.update(snapshot);
    await flush();
    const nodes = SLOTS.map((name) => p.slot(name));
    for (const lang of ['es', 'ja']) {
      p.win.i18n.set(lang);
      p.page.refreshLabels();
      const fresh = mount(snapshot, { lang });
      fresh.page.update(snapshot);
      await flush();
      assert.equal(p.container.textContent, fresh.container.textContent, lang);
    }
    SLOTS.forEach((name, i) => assert.equal(p.slot(name), nodes[i], `${name} is not rebuilt`));
    assert.equal(p.guardCalls(), 1, 'a language change asks nothing');
  }
});

test('page follows the existing look: known v25 classes, no pills, no version', async () => {
  const sheet = path.join(RENDERER_DIR, 'styles', 'v25-power-pages.css');
  const known = read(RENDERER_DIR, 'styles', 'adw.css') + read(RENDERER_DIR, 'v25-graph.js')
    + (fs.existsSync(sheet) ? read(sheet) : '');
  const version = read(ROOT_DIR, 'VERSION').trim();
  for (const snapshot of [snap(), BARE]) {
    const p = mount(snapshot);
    await flush();
    const styled = p.container.querySelectorAll('[class]');
    assert.ok(styled.length > 0);
    for (const el of styled) {
      for (const cls of el.className.split(/\s+/).filter(Boolean)) {
        assert.match(cls, /^v25-/, `class ${cls}`);
        assert.doesNotMatch(cls, /pill|badge|chip/i, `status pill class ${cls}`);
        assert.match(known, new RegExp(`(?<![\\w-])${cls}(?![\\w-])`), `class ${cls} already exists`);
      }
    }
    assert.ok(!p.container.textContent.includes(version), 'no version number');
  }
});

/* ---- life cycle ---- */

test('update keeps the page, the rows and the graph in place', () => {
  const p = mount(snap());
  p.page.update(snap());
  const nodes = SLOTS.map((name) => p.slot(name));
  const rows = p.rowNodes();
  const paths = p.container.querySelectorAll('path');
  const warmer = SENSORS.map((s) => ({ ...s, temp_c: s.temp_c + 1 }));
  p.page.update(snap({ cpu: { ...CPU, package: 70 }, sensors: warmer }));
  assert.match(p.row('cpu'), deg(70));
  assert.match(p.sensorRow(48), /\S/);
  SLOTS.forEach((name, i) => assert.equal(p.slot(name), nodes[i], `${name} node is kept`));
  const rowsAfter = p.rowNodes();
  assert.equal(rowsAfter.length, rows.length);
  rows.forEach((node, i) => assert.equal(rowsAfter[i], node, 'rows are kept while the sensors are the same'));
  const after = p.container.querySelectorAll('path');
  assert.equal(after.length, paths.length, 'no graph is added on a tick');
  paths.forEach((node, i) => assert.equal(after[i], node, 'graph nodes are kept'));

  p.page.update(snap({ sensors: SENSORS.filter((s) => s.kind !== 'wifi') }));
  assert.equal(p.rows('sensor').filter((t) => /wi-?fi/i.test(t)).length, 0, 'a sensor that went away leaves the list');
});

test('destroy removes graphs, timers and listeners, and a late reply writes nothing', async () => {
  let answer;
  const p = mount(snap(), { reply: () => new Promise((resolve) => { answer = resolve; }) });
  p.page.update(snap());
  p.page.refreshLabels();
  p.page.destroy();
  assert.equal(p.timers.size, 0, 'no timer is left');
  // listeners on nodes the page removes die with them; these targets outlive the page
  const lasting = [p.win, p.doc, p.doc.body, p.doc.documentElement, p.container];
  const left = p.listeners.filter((l) => lasting.includes(l.target) || /^on[A-Z]/.test(l.type));
  assert.equal(left.length, 0, 'no listener or subscription is left');
  assert.ok(p.controllers.length >= 1, 'the graph passed in is the one used');
  assert.ok(p.controllers.every((c) => c.destroyed), 'every graph is destroyed');
  assert.equal(p.container.children.length, 0, 'the container is empty');
  assert.equal(p.guardCalls(), 1);
  answer(GUARD_ON);
  await flush();
  assert.equal(p.container.textContent, '');
});
