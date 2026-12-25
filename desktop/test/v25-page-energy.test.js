'use strict';
// v25 Energy page: what it shows, what it never claims, and how it lives and dies.
//
// Interface exercised here (desktop/renderer/v25-page-energy.js):
//   module.exports and window.RogV25PageEnergy: { extractEnergyModel, createEnergyPage }
//   extractEnergyModel(snapshot) -> { cpuWatts, gpuWatts, batteryWatts, totalWatts, profile }
//       numbers or null. profile is 'power-saver' | 'balanced' | 'performance' | null
//       ('quiet' is 'power-saver'). batteryWatts is the reading as it comes (a magnitude;
//       battery.status gives the direction). totalWatts, the whole machine, is the battery
//       reading and exists only while running on the battery: battery.on_ac === false and
//       battery.status === 'Discharging'.
//   createEnergyPage({ document, window, container, t, graph, shell, snapshot, rog, storage })
//       -> { update(snapshot, { push }), refreshLabels(), destroy() }
//   Elements found by data-v25-energy="...". A watts or profile element holds only its value.
//       cpu-watts   "45.3 W" or "—"
//       cpu-reason  why CPU power cannot be read; hidden or empty when it can
//       gpu-watts   "30.2 W" or "—"   (snapshot.gpu.active.power)
//       battery     watts plus the direction in words ("Charging" / "Discharging"), or "—"
//       total       "88.4 W", "Plugged in" or "—"
//       profile     the profile name in the chosen language, or "—"
//   The CPU and GPU watts history is drawn with controllers made by the graph passed in
//   (graph.createGraphController).
//   Everything shown comes from the snapshot: the page makes no rog calls. Language changes
//   reach it through refreshLabels(), so it does not subscribe to i18n.onChange.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-energy.js');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));
const Summary = require(path.join(RENDERER_DIR, 'v25-summary.js'));

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const SLOTS = ['cpu-watts', 'gpu-watts', 'battery', 'total', 'profile'];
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
  const container = body.appendChild(new FakeElement('section', { id: 'page-energy' }));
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
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-energy.js must exist');
  env.load(PAGE_PATH);
  assert.ok(env.win.RogV25PageEnergy, 'window.RogV25PageEnergy');
  return env.win.RogV25PageEnergy;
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
  const rogCalls = [];
  const rog = new Proxy({}, {
    get: (_, name) => (typeof name !== 'string' || name === 'then' ? undefined : () => {
      rogCalls.push(name);
      return Promise.resolve(null);
    }),
  });
  const page = api.createEnergyPage({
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

  const slot = (name) => env.container.querySelector(`[data-v25-energy="${name}"]`);
  const value = (name) => {
    const el = slot(name);
    assert.ok(el, `element data-v25-energy="${name}"`);
    return el.textContent.trim();
  };
  const reason = () => {
    const el = slot('cpu-reason');
    for (let n = el; n; n = n.parentNode) if (n.hidden) return '';
    return el ? el.textContent.trim() : '';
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
  return { ...env, page, controllers, rogCalls, slot, value, reason, title, lines, texts };
}

/* ---- snapshots (shape of the live JSON) ---- */

const ON_CHARGER = { capacity: 80, status: 'Charging', watts: 22.6, on_ac: true, charge_limit: 80 };

function snap(over = {}) {
  return {
    schema: 1,
    rapl_available: true,
    cpu_watts: 45.3,
    asus_profile: 'balanced',
    ppd_profile: 'balanced',
    gpu: { mode: 'Hybrid', active: { vendor: 'nvidia', name: 'Test GPU', power: 30.2 } },
    battery: { capacity: 62, status: 'Discharging', watts: 88.4, on_ac: false, charge_limit: 80 },
    procs: [],
    ...over,
  };
}

const watts = (n) => new RegExp(`^${String(n).replace('.', '[.,]')}\\s*W$`);
const noJunk = (text) => assert.doesNotMatch(text, /NaN|undefined|null|Infinity|\[object/);

/* ---- module and model ---- */

test('energy page module is exported for Node and for the browser', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-energy.js must exist');
  const node = require(PAGE_PATH);
  const browser = loadPageModule(createEnv());
  for (const api of [node, browser]) {
    assert.equal(typeof api.extractEnergyModel, 'function');
    assert.equal(typeof api.createEnergyPage, 'function');
  }
});

test('energy model reads watts, normalizes the profile and leaves missing values null', () => {
  const { extractEnergyModel } = loadPageModule(createEnv());
  const m = extractEnergyModel(snap());
  assert.equal(m.cpuWatts, 45.3);
  assert.equal(m.gpuWatts, 30.2);
  assert.equal(m.batteryWatts, 88.4);
  assert.equal(m.totalWatts, 88.4);
  assert.equal(m.profile, 'balanced');

  assert.equal(extractEnergyModel(snap({ battery: ON_CHARGER })).batteryWatts, 22.6);
  assert.equal(extractEnergyModel(snap({ battery: ON_CHARGER })).totalWatts, null);
  assert.equal(extractEnergyModel(snap({ rapl_available: false })).cpuWatts, null);
  assert.equal(extractEnergyModel(snap({ asus_profile: 'quiet', ppd_profile: null })).profile, 'power-saver');
  assert.equal(extractEnergyModel(snap({ asus_profile: null, ppd_profile: 'power-saver' })).profile, 'power-saver');

  for (const empty of [null, undefined, {}, { battery: null, gpu: { active: null } }]) {
    const e = extractEnergyModel(empty);
    for (const key of ['cpuWatts', 'gpuWatts', 'batteryWatts', 'totalWatts', 'profile']) {
      assert.equal(e[key], null, `${key} of ${JSON.stringify(empty)}`);
    }
  }
});

/* ---- what the page shows ---- */

test('energy page shows CPU and GPU watts with their unit', () => {
  const p = mount(snap());
  assert.match(p.value('cpu-watts'), watts(45.3));
  assert.match(p.value('gpu-watts'), watts(30.2));
  assert.equal(p.reason(), '', 'no reason while CPU power can be read');
  assert.ok(p.title().length > 0);
});

test('unreadable CPU power shows a plain reason, never a number, and the rest stays live', () => {
  const p = mount(snap({ rapl_available: false, cpu_watts: 0 }));
  assert.equal(p.value('cpu-watts'), DASH);
  assert.ok(p.reason().length > 4, 'the reason is written on the page');
  assert.doesNotMatch(p.reason(), /\/sys|\/proc|sudo|chmod|\.sh\b|energy_uj|rapl_available|<code/i);
  assert.match(p.value('gpu-watts'), watts(30.2));
  assert.match(p.value('total'), watts(88.4));

  p.page.update(snap());
  assert.match(p.value('cpu-watts'), watts(45.3));
  assert.equal(p.reason(), '', 'the reason goes away when the reading comes back');

  p.page.update(snap({ rapl_available: false, cpu_watts: null }));
  assert.equal(p.value('cpu-watts'), DASH);
  assert.ok(p.reason().length > 4);
});

test('a first sample without CPU watts shows a dash and does not claim they are unreadable', () => {
  const p = mount(snap({ cpu_watts: null }));
  assert.equal(p.value('cpu-watts'), DASH);
  assert.equal(p.reason(), '');
});

test('a sleeping or silent GPU shows a dash, never 0 W', () => {
  const p = mount(snap({ gpu: { mode: 'Hybrid', active: null } }));
  assert.equal(p.value('gpu-watts'), DASH);
  assert.match(p.value('cpu-watts'), watts(45.3));
  for (const gpu of [{ active: { vendor: 'amd', power: null } }, undefined, null]) {
    p.page.update(snap({ gpu }));
    assert.equal(p.value('gpu-watts'), DASH, `gpu=${JSON.stringify(gpu)}`);
  }
});

test('battery flow shows the watts and which way they go', () => {
  const p = mount(snap({ battery: ON_CHARGER }));
  assert.match(p.value('battery'), /22[.,]6\s*W/);
  assert.match(p.value('battery'), /\bcharging\b/i);
  assert.doesNotMatch(p.value('battery'), /discharging/i);

  p.page.update(snap());
  assert.match(p.value('battery'), /88[.,]4\s*W/);
  assert.match(p.value('battery'), /discharging/i);

  // plugged in and idle: 0 W is a real reading, not a missing one
  p.page.update(snap({ battery: { capacity: 80, status: 'Not charging', watts: 0, on_ac: true } }));
  assert.match(p.value('battery'), /(^|[^\d.,])0([.,]0)?\s*W/);
  assert.doesNotMatch(p.value('battery'), /discharging/i);

  p.page.update(snap({ battery: { capacity: 80, status: 'Discharging', watts: null, on_ac: false } }));
  assert.doesNotMatch(p.value('battery'), /\d\s*W/);

  p.page.update(snap({ battery: null }));
  assert.equal(p.value('battery'), DASH);
  noJunk(p.container.textContent);
});

test('whole-machine watts appear only on battery power, never on the charger', () => {
  const p = mount(snap());
  assert.match(p.value('total'), watts(88.4));
  const cases = {
    'charging on the charger': ON_CHARGER,
    'charging from a supply that is not listed': { capacity: 50, status: 'Charging', watts: 22.6, on_ac: false },
    'weak charger, battery draining': { capacity: 50, status: 'Discharging', watts: 17.1, on_ac: true },
    'power source unknown': { capacity: 50, status: 'Unknown', watts: 9.5, on_ac: null },
    'on battery without a reading': { capacity: 50, status: 'Discharging', watts: null, on_ac: false },
    'no battery': null,
  };
  for (const [name, battery] of Object.entries(cases)) {
    p.page.update(snap());
    p.page.update(snap({ battery }));
    // on the charger the row says so; it never shows watts and is only empty when nothing is known
    assert.equal(p.value('total'), battery && battery.on_ac === true ? 'Plugged in' : DASH, name);
  }
});

test('profile is named with the words used on screen', () => {
  const p = mount(snap({ asus_profile: 'quiet', ppd_profile: 'power-saver' }));
  const saver = () => {
    assert.match(p.value('profile'), /silent/i);
    assert.doesNotMatch(p.value('profile'), /quiet|power[-_ ]saver|saver|eco/i);
  };
  saver();
  p.page.update(snap({ asus_profile: 'quiet', ppd_profile: null }));
  saver();
  p.page.update(snap({ asus_profile: null, ppd_profile: 'power-saver' }));
  saver();
  p.page.update(snap());
  assert.match(p.value('profile'), /balanced/i);
  p.page.update(snap({ asus_profile: 'performance', ppd_profile: 'performance' }));
  assert.match(p.value('profile'), /performance/i);
  p.page.update(snap({ asus_profile: null, ppd_profile: null }));
  assert.equal(p.value('profile'), DASH);

  const es = mount(snap({ asus_profile: 'quiet', ppd_profile: 'power-saver' }), 'es');
  assert.match(es.value('profile'), /silencioso/i);
});

test('loading and empty snapshots show dashes, no zeros and no error', () => {
  for (const snapshot of [undefined, {}]) {
    const p = mount(snapshot);
    if (snapshot) p.page.update(snapshot);
    for (const name of SLOTS) assert.equal(p.value(name), DASH, `${name} with ${JSON.stringify(snapshot)}`);
    assert.equal(p.reason(), '');
    assert.equal(p.lines().length, 0, 'nothing is drawn without readings');
    noJunk(p.container.textContent);
  }
});

test('the demo snapshot, with a partial battery, renders cleanly', () => {
  const fx = Summary.buildDemoFixture();
  const last = fx.snapshots[fx.snapshots.length - 1];
  const p = mount(last);
  assert.match(p.value('cpu-watts'), /^\d+([.,]\d+)?\s*W$/);
  assert.match(p.value('gpu-watts'), /^\d+([.,]\d+)?\s*W$/);
  assert.equal(p.value('total'), 'Plugged in', 'the demo laptop is on the charger');
  noJunk(p.container.textContent);
});

/* ---- power graph ---- */

test('power graph draws CPU and GPU watts and leaves gaps for missing readings', () => {
  const feed = (over) => {
    const p = mount(snap(over));
    for (let i = 0; i < 3; i += 1) p.page.update(snap(over));
    return p;
  };
  assert.ok(feed({}).lines().length >= 2, 'one series for the CPU and one for the GPU');
  assert.ok(feed({ gpu: { active: null } }).lines().length >= 1, 'CPU alone is still drawn');
  assert.ok(feed({ rapl_available: false, cpu_watts: null }).lines().length >= 1, 'GPU alone is still drawn');
  assert.equal(feed({ rapl_available: false, cpu_watts: null, gpu: { active: null } }).lines().length, 0);

  const p = feed({});
  const before = p.lines();
  p.page.update(snap({ cpu_watts: 12.5 }), { push: false });
  assert.deepEqual(Array.from(p.lines()), Array.from(before), 'push: false adds no sample');
  p.page.update(snap({ cpu_watts: 12.5 }));
  assert.notDeepEqual(Array.from(p.lines()), Array.from(before), 'a new sample moves the graph');
});

/* ---- per-app figures ---- */

test('any per-app watts are labelled as an estimate', () => {
  const procs = [
    { pid: 11, name: 'zz-render-job', cpu: 40, cpu_core: 800, mem_mb: 900, last_cpu: 1 },
    { pid: 12, name: 'zz-browser', cpu: 8, cpu_core: 160, mem_mb: 1200, last_cpu: 2 },
  ];
  for (const [lang, word] of [['en', /estimate/i], ['es', /estima/i]]) {
    const p = mount(snap({ procs }), lang);
    p.page.update(snap({ procs }));
    const text = p.container.textContent;
    if (/zz-(render-job|browser)/.test(text)) assert.match(text, word, `${lang}: per-app figures say estimate`);
  }
});

/* ---- languages and copy ---- */

test('every text the page registers exists in the 8 languages', () => {
  const before = new Set(Object.keys(createEnv().win.i18n.dump()));
  const p = mount(snap({ rapl_available: false }));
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

test('title, reason and battery direction are translated in the 8 languages', () => {
  const saver = { rapl_available: false, asus_profile: 'quiet', ppd_profile: 'power-saver' };
  const seen = {};
  for (const lang of LANGS) {
    const p = mount(snap(saver), lang);
    seen[lang] = {
      title: p.title(), reason: p.reason(), battery: p.value('battery'), profile: p.value('profile'),
    };
    for (const [name, text] of Object.entries(seen[lang])) assert.ok(text && text !== DASH, `${name} in ${lang}`);
    for (const text of p.texts()) {
      assert.doesNotMatch(text, /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, `raw key on screen in ${lang}`);
    }
  }
  for (const lang of LANGS.slice(1)) {
    for (const name of ['title', 'reason', 'battery', 'profile']) {
      assert.notEqual(seen[lang][name], seen.en[name], `${name} is not left in English for ${lang}`);
    }
  }
});

test('refreshLabels switches language in place', () => {
  for (const snapshot of [snap(), snap({ rapl_available: false, battery: ON_CHARGER })]) {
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
  for (const snapshot of [snap(), snap({ rapl_available: false })]) {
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
  const nodes = SLOTS.map((name) => p.slot(name));
  const paths = p.container.querySelectorAll('path');
  p.page.update(snap({ cpu_watts: 12.5, battery: ON_CHARGER, asus_profile: 'performance', ppd_profile: 'performance' }));
  assert.match(p.value('cpu-watts'), watts(12.5));
  assert.equal(p.value('total'), 'Plugged in');
  SLOTS.forEach((name, i) => assert.equal(p.slot(name), nodes[i], `${name} node is kept`));
  const after = p.container.querySelectorAll('path');
  assert.equal(after.length, paths.length, 'no graph is added on a tick');
  paths.forEach((node, i) => assert.equal(after[i], node, 'graph nodes are kept'));
});

test('destroy removes graphs, timers and listeners, and the page makes no calls', () => {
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
  assert.deepEqual(p.rogCalls, [], 'everything comes from the snapshot');
});

test('the Power Center dialog stays in the menu', () => {
  const app = read(RENDERER_DIR, 'app.js');
  assert.match(app, /\{\s*id:\s*'power',\s*labelKey:\s*'topbar\.power'/);
  assert.match(app, /\bpower:\s*'power-btn'/);
  assert.match(read(RENDERER_DIR, 'index.html'), /id="power-btn"/);
});
