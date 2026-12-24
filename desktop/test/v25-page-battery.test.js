'use strict';
// v25 Battery page: what it shows, what it never claims, how the charge limit is changed and
// how the page lives and dies.
//
// Interface exercised here (desktop/renderer/v25-page-battery.js):
//   module.exports and window.RogV25PageBattery: { extractBatteryModel, createBatteryPage }
//   extractBatteryModel(snapshot) -> { present, charge, health, cycles, energyNowWh,
//       energyFullWh, energyDesignWh, voltageV, chargeLimit }
//       present is true when snapshot.battery is an object. The rest are numbers or null, from
//       capacity, health_percent, cycle_count, energy_now_wh, energy_full_wh,
//       energy_full_design_wh, voltage_v and charge_limit. A cycle count of 0 is null: firmware
//       that does not count cycles reports 0 (the current Battery panel does the same).
//   createBatteryPage({ document, window, container, t, graph, shell, snapshot, rog, storage })
//       -> { update(snapshot, { push }), refreshLabels(), destroy() }
//   Elements found by data-v25-battery="...". A value element holds only its value or "—".
//       charge          "80 %"
//       health          "86.3 %"
//       cycles          "212"
//       energy-now      "62.17 Wh"
//       energy-full     "77.71 Wh"
//       energy-design   "90 Wh"
//       voltage         "15.92 V"
//       limit           "80 %": the limit the last snapshot reports, never the one asked for
//       limit-input     <input type="number" min="20" max="100"> with an accessible name. It
//                       follows the snapshot until the user edits it; an edit that was not
//                       applied yet survives the ticks, also after focus leaves the field.
//       limit-apply     <button type="button">. A click calls rog.setBatteryLimit(number), the
//                       only call the page makes. One change at a time.
//       notice          hidden or empty, except "No battery" for battery: null and "No data"
//                       after update(null). Before the first snapshot the page is loading:
//                       dashes and no notice.
//   limit-input and limit-apply are disabled or hidden when the snapshot reports no limit.
//   A change that fails ({ ok: false } or a rejection) is told either in
//   data-v25-battery="limit-error" (aria-live, or role status or alert) or through
//   window.toast(message, 'err') as the current Battery panel does. The message is the page's
//   own, in the chosen language: it carries no paths or command names from the reply. The input
//   then goes back to the limit the snapshot reports.
//   The charge history is drawn with controllers made by the graph passed in
//   (graph.createGraphController). Without stored history it claims no 24 hours.
//   One update() is one sample unless push is false.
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
const PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-battery.js');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));
const Summary = require(path.join(RENDERER_DIR, 'v25-summary.js'));

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const SLOTS = [
  'charge', 'health', 'cycles', 'energy-now', 'energy-full', 'energy-design', 'voltage', 'limit',
];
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
    get value() { return this._value ?? this.getAttribute('value') ?? ''; }
    set value(v) { this._value = String(v ?? ''); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    matches(selector) { return this._matches(selector); }
    closest(selector) {
      for (let n = this; n; n = n.parentNode) if (n.nodeType === 1 && n._matches(selector)) return n;
      return null;
    }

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
  const container = body.appendChild(new FakeElement('section', { id: 'page-battery' }));
  doc = {
    activeElement: body,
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
  // bubbles from the element to the document, as a click or a keystroke does
  const fire = (el, type) => {
    const event = {
      type, target: el, preventDefault() {}, stopPropagation() { this.stopped = true; },
    };
    for (let n = el; n && !event.stopped; n = n === doc.documentElement ? doc : n.parentNode) {
      event.currentTarget = n;
      const on = n[`on${type}`];
      if (typeof on === 'function') on.call(n, event);
      for (const l of listeners.filter((x) => x.target === n && x.type === type)) l.fn.call(n, event);
    }
  };
  return { win, doc, container, load, listeners, timers, fire };
}

function loadPageModule(env) {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-battery.js must exist');
  env.load(PAGE_PATH);
  assert.ok(env.win.RogV25PageBattery, 'window.RogV25PageBattery');
  return env.win.RogV25PageBattery;
}

function mount(snapshot, lang = 'en') {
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
  // setBatteryLimit stays pending until the test answers it
  const rogCalls = [];
  const limits = [];
  let answer = null;
  const rog = new Proxy({}, {
    get: (_, name) => (typeof name !== 'string' || name === 'then' ? undefined : (...args) => {
      if (name !== 'historyQuery') rogCalls.push(name); // reading the stored history is not a change
      if (name !== 'setBatteryLimit') return Promise.resolve(null);
      limits.push(args);
      return new Promise((resolve, reject) => { answer = { resolve, reject }; });
    }),
  });
  // only error toasts count as a failure message; a confirmation may use the same channel
  const errors = [];
  env.win.toast = (message, kind) => { if (kind === 'err') errors.push(String(message)); };
  const page = api.createBatteryPage({
    document: env.doc,
    window: env.win,
    container: env.container,
    t: env.win.t,
    graph,
    shell: Shell,
    snapshot,
    rog,
    storage: env.win.localStorage,
  });

  const slot = (name) => env.container.querySelector(`[data-v25-battery="${name}"]`);
  const get = (name) => {
    const el = slot(name);
    assert.ok(el, `element data-v25-battery="${name}"`);
    return el;
  };
  const value = (name) => get(name).textContent.trim();
  const shown = (el) => {
    for (let n = el; n; n = n.parentNode) if (n.hidden || n.style.display === 'none') return false;
    return true;
  };
  const visibleText = (name) => {
    const el = slot(name);
    return el && shown(el) ? el.textContent.trim() : '';
  };
  const notice = () => visibleText('notice');
  const message = () => visibleText('limit-error') || errors[errors.length - 1] || '';
  const usable = (name) => {
    const el = slot(name);
    return Boolean(el) && shown(el) && !el.disabled;
  };
  // what a user can do: nothing happens on a control that is hidden or disabled
  const press = () => {
    if (!usable('limit-apply')) return;
    get('limit-apply').focus();
    env.fire(get('limit-apply'), 'click');
  };
  const type = (text) => {
    const el = get('limit-input');
    el.focus();
    el.value = text;
    env.fire(el, 'input');
    env.fire(el, 'change');
  };
  const reply = async (result) => {
    assert.ok(answer, 'setBatteryLimit was called');
    if (result instanceof Error) answer.reject(result); else answer.resolve(result);
    await new Promise((resolve) => { setImmediate(resolve); });
  };
  const title = () => {
    const h1 = env.container.querySelector('h1');
    assert.ok(h1, 'the page has a heading');
    return h1.textContent.trim();
  };
  const lines = () => env.container.querySelectorAll('.v25-graph-line, .v25-graph-line2')
    .map((p) => p.getAttribute('d'))
    .filter(Boolean);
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
  return {
    ...env, page, controllers, rogCalls, limits, slot, get, value, notice, message,
    usable, press, type, reply, title, lines, texts,
  };
}

/* ---- snapshots (shape of the live JSON) ---- */

const BATTERY = {
  capacity: 80,
  status: 'Not charging',
  watts: 0,
  charge_limit: 80,
  voltage_v: 15.92,
  on_ac: true,
  energy_full_wh: 77.71,
  energy_full_design_wh: 90.0,
  energy_now_wh: 62.17,
  health_percent: 86.3,
  cycle_count: 212,
};

const snap = (battery = {}) => ({
  schema: 1,
  battery: battery === null ? null : { ...BATTERY, ...battery },
});

const noJunk = (text) => assert.doesNotMatch(text, /NaN|undefined|null|Infinity|\[object/);
const percent = (n) => new RegExp(`^${n}\\s*%$`);
const MODEL_KEYS = [
  'charge', 'health', 'cycles', 'energyNowWh', 'energyFullWh', 'energyDesignWh', 'voltageV',
  'chargeLimit',
];

const assertData = (p) => {
  assert.match(p.value('charge'), percent(80));
  assert.match(p.value('health'), /^86([.,]3)?\s*%$/);
  assert.equal(p.value('cycles'), '212');
  assert.match(p.value('energy-now'), /^62([.,](2|17))?\s*Wh$/);
  assert.match(p.value('energy-full'), /^(77[.,](7|71)|78)\s*Wh$/);
  assert.match(p.value('energy-design'), /^90([.,]0+)?\s*Wh$/);
  assert.match(p.value('voltage'), /^15[.,]9(2)?\s*V$/);
  assert.match(p.value('limit'), percent(80));
};

/* ---- module and model ---- */

test('battery page module is exported for Node and for the browser', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-battery.js must exist');
  const node = require(PAGE_PATH);
  const browser = loadPageModule(createEnv());
  for (const api of [node, browser]) {
    assert.equal(typeof api.extractBatteryModel, 'function');
    assert.equal(typeof api.createBatteryPage, 'function');
  }
});

test('battery model reads the snapshot and leaves missing values null', () => {
  const { extractBatteryModel } = loadPageModule(createEnv());
  const m = extractBatteryModel(snap());
  assert.equal(m.present, true);
  assert.deepEqual(
    MODEL_KEYS.map((key) => m[key]),
    [80, 86.3, 212, 62.17, 77.71, 90, 15.92, 80],
  );

  assert.equal(extractBatteryModel(snap({ cycle_count: 0 })).cycles, null);
  assert.equal(extractBatteryModel(snap({ capacity: 0 })).charge, 0, '0 % is a real reading');

  for (const empty of [null, undefined, {}, { battery: null }]) {
    const e = extractBatteryModel(empty);
    assert.equal(e.present, false, JSON.stringify(empty));
    for (const key of MODEL_KEYS) assert.equal(e[key], null, `${key} of ${JSON.stringify(empty)}`);
  }
});

/* ---- states ---- */

test('data: charge, health, cycles, energy, voltage and the charge limit', () => {
  const p = mount(snap());
  assertData(p);
  assert.equal(p.get('limit-input').value, '80');
  assert.equal(p.usable('limit-input'), true);
  assert.equal(p.usable('limit-apply'), true);
  assert.equal(p.notice(), '');
  assert.ok(p.title().length > 0);
  noJunk(p.container.textContent);
});

test('loading: dashes, no notice, nothing to apply and nothing drawn', () => {
  const p = mount(undefined);
  for (const name of SLOTS) assert.equal(p.value(name), DASH, name);
  assert.equal(p.notice(), '');
  assert.doesNotMatch(p.container.textContent, /no data|no battery/i);
  assert.equal(p.usable('limit-apply'), false);
  assert.equal(p.lines().length, 0);
  noJunk(p.container.textContent);
});

test('empty: a machine without a battery says "No battery"', () => {
  const p = mount(snap(null));
  p.page.update(snap(null));
  assert.match(p.notice(), /no battery/i);
  for (const name of SLOTS) {
    const el = p.slot(name);
    if (el) assert.ok(el.textContent.trim() === DASH || el.textContent.trim() === '', name);
  }
  assert.equal(p.usable('limit-apply'), false);
  assert.equal(p.lines().length, 0);
  noJunk(p.container.textContent);

  p.page.update(snap());
  assert.equal(p.notice(), '', 'the notice goes away when a battery shows up');
  assertData(p);
});

test('error: losing the data says "No data" and leaves no old reading on screen', () => {
  const p = mount(snap());
  p.page.update(null);
  assert.match(p.notice(), /no data/i);
  for (const name of SLOTS) assert.equal(p.value(name), DASH, name);
  assert.equal(p.usable('limit-apply'), false);
  noJunk(p.container.textContent);

  p.page.update(snap());
  assert.equal(p.notice(), '');
  assertData(p);
  assert.equal(p.usable('limit-apply'), true);
});

test('partial: each missing value is a dash, never 0, and the rest stays', () => {
  const cases = {
    capacity: 'charge',
    health_percent: 'health',
    cycle_count: 'cycles',
    energy_now_wh: 'energy-now',
    energy_full_wh: 'energy-full',
    energy_full_design_wh: 'energy-design',
    voltage_v: 'voltage',
    charge_limit: 'limit',
  };
  for (const [key, name] of Object.entries(cases)) {
    for (const missing of [null, undefined]) {
      const p = mount(snap());
      p.page.update(snap({ [key]: missing }));
      assert.equal(p.value(name), DASH, `${name} when ${key} is ${missing}`);
      for (const other of SLOTS.filter((s) => s !== name)) {
        assert.notEqual(p.value(other), DASH, `${other} when ${key} is ${missing}`);
      }
      assert.equal(p.notice(), '');
      noJunk(p.container.textContent);
    }
  }
  assert.equal(mount(snap({ cycle_count: 0 })).value('cycles'), 'Not reported by this battery');
  assert.match(mount(snap({ capacity: 0 })).value('charge'), percent(0));
});

test('a battery without a charge limit offers no change', () => {
  const p = mount(snap({ charge_limit: null }));
  assert.equal(p.value('limit'), DASH);
  assert.equal(p.usable('limit-apply'), false);
  assert.equal(p.usable('limit-input'), false);
  p.press();
  assert.deepEqual(p.rogCalls, []);
});

test('the demo snapshot, with a partial battery, renders cleanly', () => {
  const fx = Summary.buildDemoFixture();
  const p = mount(fx.snapshots[fx.snapshots.length - 1]);
  assert.match(p.value('charge'), /^\d+\s*%$/);
  assert.match(p.value('limit'), /^(\d+\s*%|—)$/);
  assert.equal(p.notice(), '');
  noJunk(p.container.textContent);
});

/* ---- what the page never claims ---- */

test('no charger watts and no 24 hour history are claimed', () => {
  for (const lang of ['en', 'es']) {
    const p = mount(snap({ status: 'Charging', watts: 22.6 }), lang);
    for (let i = 0; i < 3; i += 1) p.page.update(snap({ status: 'Charging', watts: 22.6 }));
    const text = p.texts().join(' | ');
    assert.doesNotMatch(text, /(charger|adapter|cargador|adaptador)[^\d|]{0,30}\d+([.,]\d+)?\s*W\b/i);
    assert.doesNotMatch(text, /\b24[\s-]*(h\b|hours?|horas)/i);
  }
});

/* ---- charge graph ---- */

test('charge graph follows the samples of this session and leaves gaps', () => {
  const feed = (levels) => {
    const p = mount(undefined);
    for (const capacity of levels) p.page.update(snap({ capacity, watts: null }));
    return p;
  };
  assert.ok(feed([80, 79, 78]).lines().length >= 1, 'the charge is drawn');
  assert.equal(feed([null, null, null]).lines().length, 0, 'nothing is drawn without readings');
  assert.notDeepEqual(
    Array.from(feed([80, 80, null, null]).lines()),
    Array.from(feed([80, 80, 0, 0]).lines()),
    'a missing reading is not drawn as 0',
  );

  const p = feed([80, 79, 78]);
  const before = Array.from(p.lines());
  p.page.update(snap({ capacity: 20, watts: null }), { push: false });
  assert.deepEqual(Array.from(p.lines()), before, 'push: false adds no sample');
  p.page.refreshLabels();
  assert.deepEqual(Array.from(p.lines()), before, 'a language change adds no sample');
  p.page.update(snap({ capacity: 20, watts: null }));
  assert.notDeepEqual(Array.from(p.lines()), before, 'a new sample moves the graph');
});

/* ---- changing the charge limit ---- */

test('Apply asks for the typed limit but shows the one that is read back', async () => {
  const p = mount(snap());
  p.type('60');
  assert.deepEqual(p.limits, [], 'typing changes nothing');
  p.press();
  assert.deepEqual(Array.from(p.limits, (args) => Array.from(args)), [[60]]);
  assert.match(p.value('limit'), percent(80), 'not the requested value while it is applied');

  p.page.update(snap());
  assert.match(p.value('limit'), percent(80));

  await p.reply({ ok: true, out: '', err: '' });
  assert.match(p.value('limit'), percent(80), 'success alone is not a reading');
  assert.equal(p.message(), '', 'no error after success');

  // the firmware may keep another value than the one asked for
  p.page.update(snap({ charge_limit: 75 }));
  assert.match(p.value('limit'), percent(75));
  assert.equal(p.get('limit-input').value, '75');
  assert.equal(p.usable('limit-apply'), true);
  assert.deepEqual(p.rogCalls, ['setBatteryLimit']);
});

test('the field follows the snapshot until it is edited, and the edit survives the ticks', () => {
  const p = mount(snap());
  p.page.update(snap({ charge_limit: 90 }));
  assert.equal(p.get('limit-input').value, '90', 'a limit changed elsewhere shows up');

  const input = p.get('limit-input');
  p.type('60');
  p.page.update(snap({ charge_limit: 90 }));
  assert.equal(input.value, '60', 'a tick does not overwrite typing');

  p.get('limit-apply').focus();
  p.page.update(snap({ charge_limit: 90 }));
  p.page.refreshLabels();
  assert.equal(p.get('limit-input'), input);
  assert.equal(input.value, '60', 'the edit is still there on the way to Apply');
  assert.match(p.value('limit'), percent(90));
  p.press();
  assert.deepEqual(Array.from(p.limits, (args) => Array.from(args)), [[60]]);
});

test('only one change runs at a time', async () => {
  const p = mount(snap());
  p.type('60');
  p.press();
  p.press();
  p.page.update(snap());
  p.press();
  assert.equal(p.limits.length, 1);

  await p.reply({ ok: true });
  p.page.update(snap({ charge_limit: 60 }));
  p.type('70');
  p.press();
  assert.deepEqual(Array.from(p.limits, (args) => args[0]), [60, 70], 'the next change is accepted');
});

const RAW = 'Error: Command failed: /usr/bin/pkexec /usr/local/libexec/rog-monitor/rog-ctl.sh battery-limit 60';
for (const [name, result] of [
  ['a refused change', { ok: false, out: '', err: RAW }],
  ['a rejected call', new Error(RAW)],
]) {
  test(`${name} returns to the real value and says so`, async () => {
    const p = mount(snap());
    p.type('60');
    p.press();
    await p.reply(result);
    assert.equal(p.get('limit-input').value, '80');
    assert.match(p.value('limit'), percent(80));
    assert.ok(p.message().length > 8, 'the failure is told');
    assert.doesNotMatch(p.message(), /\/usr|pkexec|rog-ctl|libexec|Command failed/);
    noJunk(p.message());
    const error = p.slot('limit-error');
    if (error && error.textContent.trim()) {
      assert.match(
        `${error.getAttribute('role')} ${error.getAttribute('aria-live')}`,
        /status|alert|polite|assertive/,
        'the message is announced',
      );
    }
    assert.equal(p.usable('limit-apply'), true, 'it can be tried again');

    p.page.update(snap());
    assert.equal(p.get('limit-input').value, '80');
    p.type('60');
    p.press();
    assert.equal(p.limits.length, 2);
    await p.reply({ ok: true });
    p.page.update(snap({ charge_limit: 60 }));
    assert.match(p.value('limit'), percent(60));
    const inline = p.slot('limit-error');
    assert.ok(!inline || inline.hidden || !inline.textContent.trim(), 'the old message is gone');
  });
}

test('the failure message is in the chosen language', async () => {
  const seen = {};
  for (const lang of LANGS) {
    const p = mount(snap(), lang);
    p.type('60');
    p.press();
    await p.reply({ ok: false, err: RAW });
    seen[lang] = p.message();
    assert.ok(seen[lang], `message in ${lang}`);
  }
  for (const lang of LANGS.slice(1)) assert.notEqual(seen[lang], seen.en, lang);
});

test('the limit field has a name and Apply is a real button', () => {
  const p = mount(snap());
  const input = p.get('limit-input');
  assert.equal(input.tagName, 'INPUT');
  assert.equal(input.getAttribute('type'), 'number');
  assert.equal(input.getAttribute('min'), '20');
  assert.equal(input.getAttribute('max'), '100');
  const id = input.getAttribute('id');
  const named = input.getAttribute('aria-label')
    || input.getAttribute('aria-labelledby')
    || input.closest('label')
    || (id && p.container.querySelector(`[for="${id}"]`));
  assert.ok(named, 'the field has an accessible name');
  const button = p.get('limit-apply');
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.getAttribute('type'), 'button');
  assert.ok(button.textContent.trim().length > 0);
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

test('title and both notices are translated in the 8 languages', () => {
  const seen = {};
  for (const lang of LANGS) {
    const p = mount(snap(), lang);
    const title = p.title();
    const raw = p.texts();
    p.page.update(snap(null));
    const empty = p.notice();
    p.page.update(null);
    seen[lang] = { title, empty, noData: p.notice() };
    for (const [name, text] of Object.entries(seen[lang])) assert.ok(text && text !== DASH, `${name} in ${lang}`);
    for (const text of [...raw, ...p.texts()]) {
      assert.doesNotMatch(text, /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, `raw key on screen in ${lang}`);
    }
  }
  for (const lang of LANGS.slice(1)) {
    for (const name of ['title', 'empty', 'noData']) {
      assert.notEqual(seen[lang][name], seen.en[name], `${name} is not left in English for ${lang}`);
    }
  }
});

test('refreshLabels switches language in place', () => {
  for (const snapshot of [snap(), snap(null)]) {
    const p = mount(snapshot);
    const nodes = SLOTS.map((name) => p.slot(name));
    for (const lang of ['es', 'ja']) {
      p.win.i18n.set(lang);
      p.page.refreshLabels();
      assert.equal(p.container.textContent, mount(snapshot, lang).container.textContent, lang);
    }
    SLOTS.forEach((name, i) => assert.equal(p.slot(name), nodes[i], `${name} is not rebuilt`));
  }
});

test('page follows the existing look: known v25 classes, no pills, no version', () => {
  const sheet = path.join(RENDERER_DIR, 'styles', 'v25-power-pages.css');
  const known = read(RENDERER_DIR, 'styles', 'adw.css') + read(RENDERER_DIR, 'v25-graph.js')
    + (fs.existsSync(sheet) ? read(sheet) : '');
  const version = read(ROOT_DIR, 'VERSION').trim();
  for (const snapshot of [snap(), snap(null)]) {
    const p = mount(snapshot);
    for (const el of p.container.querySelectorAll('[class]')) {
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

test('update keeps the page in place instead of rebuilding it', () => {
  const p = mount(snap());
  const names = [...SLOTS, 'limit-input', 'limit-apply'];
  const nodes = names.map((name) => p.get(name));
  p.page.update(snap());
  const paths = p.container.querySelectorAll('path');
  p.page.update(snap({ capacity: 41, voltage_v: 14.8 }));
  assert.match(p.value('charge'), percent(41));
  assert.match(p.value('voltage'), /^14[.,]80?\s*V$/);
  names.forEach((name, i) => assert.equal(p.slot(name), nodes[i], `${name} node is kept`));
  const after = p.container.querySelectorAll('path');
  assert.equal(after.length, paths.length, 'no graph is added on a tick');
  paths.forEach((node, i) => assert.equal(after[i], node, 'graph nodes are kept'));
});

test('destroy removes graphs, timers and listeners, and only a press calls anything', () => {
  const p = mount(snap());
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
  assert.deepEqual(p.rogCalls, [], 'no call without a press');
});

test('a reply that arrives after destroy writes nothing', async () => {
  const p = mount(snap());
  p.type('60');
  p.press();
  p.page.destroy();
  await p.reply({ ok: false, err: RAW });
  assert.equal(p.container.children.length, 0);
  assert.equal(p.timers.size, 0);
});
