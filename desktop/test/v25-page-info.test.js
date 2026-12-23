'use strict';
// v25 System info page: the facts it shows, what it never claims, and how it lives and dies.
//
// Interface exercised here (desktop/renderer/v25-page-info.js):
//   module.exports and window.RogV25PageInfo: { extractInfoModel, createInfoPage }
//   extractInfoModel(snapshot) -> { empty, groups, version }
//       empty and groups are what viewModel(snapshot) of sysinfo-view.js returns.
//       version is snapshot.version, or null.
//   createInfoPage({ document, window, container, t, graph, shell, snapshot, rog, storage })
//       -> { update(snapshot, opts), refreshLabels(), destroy() }
//   Sources:
//       machine, age, usage, battery   snapshot.provenance, through viewModel / formatValue
//       version                        snapshot.version
//       drivers                        rog.getDrivers()    once per page, never per tick
//       displays                       rog.listDisplays()  once per page, never per tick
//   Both are asked for the first time the page is on screen (container.hidden false, seen at
//   creation or in update()), never while it is hidden, and again only by Try again. Neither
//   waits for the other.
//   Screen sizes are the desktop's scaled size, not the panel's pixels: they are rounded to
//   whole numbers and are not called a resolution.
//   In the browser sysinfo-view.js (window.RogSysInfo) is loaded before the page.
//   Elements:
//       [data-v25-info-row="<id>"]   one fact: its label and, inside it,
//           [data-v25-info-value]    only the value, or "—"
//           [data-v25-info-note]     the reason or caveat, when there is one
//         The row of a provenance fact also carries its confidence, its source (text or title)
//         and the stale mark.
//         ids: every provenance field id (one row per disk for disk_hours and disk_cycles),
//              "version", "distro", "kernel", "driver" (one row per device; the device name
//              is in the row, driver and version in the value), "display" (one row per screen;
//              value "<width> × <height>"), and "secure_boot", "memory_date",
//              "gpu_load_hours", whose value is always the "Not exposed" of
//              prov.conf.not_exposed, with a reason in the note.
//         "version", "distro", "kernel" and the last three are there from the start, with "—"
//         while there is nothing to show.
//       [data-v25-info-error="drivers"|"displays"]    what failed; hidden, empty or absent otherwise
//       [data-v25-info-retry="drivers"|"displays"]    the Try again button
//   Language changes reach the page through refreshLabels(), so it does not subscribe to
//   i18n.onChange.
//   sysinfo-view.js has no text for the field system_boot_hours nor for its note
//   journal_retained_includes_sleep (provenance_view.py has both), so the page brings them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-info.js');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));
const SysInfo = require(path.join(RENDERER_DIR, 'sysinfo-view.js'));

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const DASH = '—';
const NEVER_EXPOSED = ['secure_boot', 'memory_date', 'gpu_load_hours'];
const READ_CALLS = ['getDrivers', 'listDisplays', 'appInfo'];

/* ---- fake DOM (parses innerHTML, supports simple and descendant selectors, events bubble) ---- */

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

function createFakeDom(listeners, addListener, removeListener) {
  let doc;
  let html;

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
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
        removeProperty(k) { delete this[k]; },
      };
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
      const attr = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      this.dataset = new Proxy({}, {
        get: (_, k) => self.attrs[attr(k)],
        set: (_, k, v) => { self.attrs[attr(k)] = String(v); return true; },
      });
    }

    get ownerDocument() { return doc; }
    get isConnected() { return html.contains(this); }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get className() { return this.attrs.class || ''; }
    set className(v) { if (v) this.attrs.class = String(v); else delete this.attrs.class; }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    _classes() { return this.className.split(/\s+/).filter(Boolean); }
    getAttribute(name) { return this.hasAttribute(name) ? this.attrs[name] : null; }
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
    setAttribute(name, val) { this.attrs[name] = String(val); }
    removeAttribute(name) { delete this.attrs[name]; }
    addEventListener(type, fn) { addListener(this, type, fn); }
    removeEventListener(type, fn) { removeListener(this, type, fn); }
    focus() { doc.activeElement = this; }

    click() {
      if (this.disabled) return;
      let stopped = false;
      const event = {
        type: 'click',
        target: this,
        preventDefault() {},
        stopPropagation() { stopped = true; },
      };
      for (let node = this; node && !stopped; node = node === html ? doc : node.parentNode) {
        event.currentTarget = node;
        if (typeof node.onclick === 'function') node.onclick(event);
        for (const l of listeners.filter((x) => x.target === node && x.type === 'click')) {
          if (typeof l.fn === 'function') l.fn.call(node, event); else l.fn.handleEvent(event);
        }
        if (node === doc) break;
      }
    }

    appendChild(node) {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.childNodes.push(node);
      return node;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'object' ? n : new TextNode(n)); }
    insertBefore(node, ref) {
      if (node.parentNode) node.parentNode.removeChild(node);
      const at = this.childNodes.indexOf(ref);
      node.parentNode = this;
      this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, node);
      return node;
    }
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
    set innerHTML(markup) {
      this.replaceChildren();
      this._html = String(markup || '');
      this._parse(this._html);
    }
    insertAdjacentHTML(_where, markup) { this._parse(String(markup)); }
    _parse(markup) {
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(markup))) {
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

    matches(selector) {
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

    closest(selector) {
      for (let n = this; n; n = n.parentNode) if (n.matches(selector)) return n;
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  html = new FakeElement('html');
  const body = html.appendChild(new FakeElement('body'));
  const container = body.appendChild(new FakeElement('section', { id: 'page-info' }));
  doc = {
    documentElement: html,
    body,
    activeElement: body,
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
  const { doc, container } = createFakeDom(listeners, addListener, removeListener);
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
  for (const name of ['i18n.js', 'v25-i18n.js', 'ui-utils.js', 'sysinfo-view.js', 'v25-graph.js']) {
    load(path.join(RENDERER_DIR, name));
  }
  // i18n.onChange has no unsubscribe: any subscription outlives the page
  const onChange = win.i18n.onChange;
  win.i18n.onChange = (fn) => { addListener(win.i18n, 'onChange', fn); onChange(fn); };
  return { win, doc, container, load, listeners, timers };
}

function loadPageModule(env) {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-info.js must exist');
  env.load(PAGE_PATH);
  assert.ok(env.win.RogV25PageInfo, 'window.RogV25PageInfo');
  return env.win.RogV25PageInfo;
}

/* ---- fake replies and snapshots (shapes of the live JSON) ---- */

const inventory = (over = {}) => ({
  schema: 1,
  distro: { id: 'testos', name: 'Test Linux 44', family: 'fedora' },
  kernel: { release: '7.3.9-test', status: 'unchecked' },
  drivers: [
    { category: 'gpu', device: 'Test RTX 9000', driver: 'nvidia', version: '610.1', status: 'consistent' },
    { category: 'wifi', device: 'Test Wireless 7', driver: 'mt7925e', version: '7.3.9-test', status: 'unchecked' },
    { category: 'audio', device: 'Test HD Audio', driver: 'snd_hda_intel', version: null, status: 'unchecked' },
  ],
  asus: {},
  mesa: { version: '26.1' },
  ...over,
});

const screens = (displays) => ({
  ok: true,
  displays: displays || [
    { index: 0, id: 1, width: 2560, height: 1600, primary: true, name: 'eDP-1' },
    { index: 1, id: 2, width: 1920, height: 1080, primary: false, name: 'HDMI-A-1' },
  ],
  current: {},
  active: 0,
});

const f = (id, group, value, kind, confidence, extra = {}) =>
  ({ id, group, value, kind, source: `/sys/test/${id}`, confidence, note: null, ...extra });

const fields = (over = {}) => [
  f('sys_vendor', 'machine', 'Test Vendor', 'text', 'hardware'),
  f('product_name', 'machine', 'Test Laptop 16', 'text', 'hardware'),
  f('board_name', 'machine', 'TB605', 'text', 'hardware'),
  f('bios_version', 'machine', '320', 'text', 'hardware'),
  f('bios_date', 'machine', '2026-08-12', 'text', 'hardware', { note: 'bios_changes' }),
  f('serial', 'machine', null, 'text', 'not_exposed', { note: 'needs_root' }),
  f('os_install_estimate', 'age', Date.UTC(2024, 4, 10, 12) / 1000, 'date', 'kernel', { note: 'earliest' }),
  f('uptime', 'age', over.uptime ?? 90061, 'seconds', 'kernel'),
  f('cpu_hours', 'usage', null, 'hours', 'not_exposed', { note: 'no_interface' }),
  f('disk_hours', 'usage', 12345, 'hours', 'hardware', { device: 'nvme0n1', age_s: 7200, stale: false, note: 'smart_cache' }),
  f('disk_hours', 'usage', 777, 'hours', 'hardware', { device: 'nvme1n1', age_s: 200000, stale: true, note: 'smart_cache' }),
  f('system_boot_hours', 'usage', 4321.4, 'hours', 'kernel', { note: 'journal_retained_includes_sleep' }),
  f('battery_cycles', 'battery', 0, 'count', 'hardware', { note: 'may_be_unreported' }),
];

const snap = (over = {}) => ({
  schema: 1,
  version: '9.8.7',
  provenance: { ts_epoch: 1, fields: fields() },
  ...over,
});

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function fakeRog(replies = {}) {
  const calls = [];
  const impl = {
    getDrivers: () => Promise.resolve(inventory()),
    listDisplays: () => Promise.resolve(screens()),
    ...replies,
  };
  const rog = new Proxy({}, {
    get: (_, name) => (typeof name !== 'string' || name === 'then' ? undefined : (...args) => {
      calls.push(name);
      return impl[name] ? impl[name](...args) : Promise.resolve(null);
    }),
  });
  const count = (name) => calls.filter((c) => c === name).length;
  return { rog, calls, count };
}

// Mounts the page; `await mount(...)` also lets the fake calls answer.
async function mount(snapshot, { lang = 'en', replies, rog, hidden = false } = {}) {
  const env = createEnv(lang);
  const api = loadPageModule(env);
  const baseline = { listeners: env.listeners.length, timers: env.timers.size };
  const fake = fakeRog(replies);
  env.container.hidden = hidden;
  const page = api.createInfoPage({
    document: env.doc,
    window: env.win,
    container: env.container,
    t: env.win.t,
    graph: env.win.RogV25Graph,
    shell: Shell,
    snapshot,
    rog: rog || fake.rog,
    storage: env.win.localStorage,
  });
  await flush();

  const rows = (id) => env.container.querySelectorAll(`[data-v25-info-row="${id}"]`);
  const row = (id) => {
    const found = rows(id);
    assert.equal(found.length, 1, `exactly one row data-v25-info-row="${id}"`);
    return found[0];
  };
  const valueOf = (el) => {
    const v = el.querySelector('[data-v25-info-value]');
    assert.ok(v, `data-v25-info-value inside row "${el.getAttribute('data-v25-info-row')}"`);
    return v.textContent.trim();
  };
  const value = (id) => valueOf(row(id));
  const note = (id) => {
    const el = row(id).querySelector('[data-v25-info-note]');
    return el ? el.textContent.trim() : '';
  };
  const values = () => env.container.querySelectorAll('[data-v25-info-value]').map((el) => el.textContent.trim());
  const visible = (el) => {
    for (let n = el; n && n !== env.container; n = n.parentNode) {
      if (n.hidden || n.classList.contains('hidden') || n.style.display === 'none') return false;
    }
    return true;
  };
  const error = (what) => {
    const el = env.container.querySelector(`[data-v25-info-error="${what}"]`);
    return el && visible(el) ? el.textContent.trim() : '';
  };
  const retry = (what) => {
    const el = env.container.querySelector(`[data-v25-info-retry="${what}"]`);
    return el && visible(el) ? el : null;
  };
  const title = () => {
    const h1 = env.container.querySelector('h1');
    assert.ok(h1, 'the page has a heading');
    return h1.textContent.trim();
  };
  const text = () => env.container.textContent;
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
  const word = (key, l = lang) => env.win.i18n.dump()[key][l];
  return {
    ...env, page, fake, baseline, rows, row, value, valueOf, values, note, error, retry, title, text, texts, word,
  };
}

const noJunk = (text) => {
  assert.doesNotMatch(text, /NaN|undefined|null|Infinity|\[object/);
  assert.doesNotMatch(text, /\{\w+\}/, 'no unfilled placeholder');
  assert.doesNotMatch(text, /prov\.[a-z]/, 'no raw text key');
};

/* ---- module and model ---- */

test('system info module is exported for Node and for the browser', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-info.js must exist');
  const node = require(PAGE_PATH);
  const browser = loadPageModule(createEnv());
  for (const api of [node, browser]) {
    assert.equal(typeof api.extractInfoModel, 'function');
    assert.equal(typeof api.createInfoPage, 'function');
  }
});

test('system info model is the "My system" view model plus the version', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-info.js must exist');
  const { extractInfoModel } = require(PAGE_PATH);
  const m = extractInfoModel(snap());
  const view = SysInfo.viewModel(snap(), null);
  assert.equal(m.empty, false);
  assert.equal(m.version, '9.8.7');
  assert.deepEqual(m.groups.map((g) => g.id), view.groups.map((g) => g.id));
  const flat = (groups) => groups.flatMap((g) => g.rows).map((r) => [r.id, r.device, r.value, r.confidence]);
  assert.deepEqual(flat(m.groups), flat(view.groups));

  for (const nothing of [null, undefined, {}, { provenance: null, version: '' }]) {
    const e = extractInfoModel(nothing);
    assert.equal(e.empty, true, JSON.stringify(nothing));
    assert.deepEqual(e.groups, []);
    assert.equal(e.version, null);
  }
});

/* ---- what the page shows ---- */

test('every machine fact shows its label, value, confidence and source', async () => {
  const p = await mount(snap());
  const view = p.win.RogSysInfo.viewModel(snap(), p.win.t);
  const seen = {};
  for (const fact of view.groups.flatMap((g) => g.rows)) {
    const at = seen[fact.id] || 0;
    seen[fact.id] = at + 1;
    const el = p.rows(fact.id)[at];
    assert.ok(el, `row for ${fact.id}`);
    assert.equal(p.valueOf(el), fact.value, fact.id);
    const content = el.textContent;
    if (fact.id !== 'system_boot_hours') assert.ok(content.includes(fact.label), `${fact.id} label`);
    assert.ok(content.includes(fact.confLabel), `${fact.id} confidence`);
    const titles = [el, ...el.querySelectorAll('[title]')].map((n) => n.getAttribute('title') || '').join(' ');
    assert.ok(`${content} ${titles}`.includes(fact.source), `${fact.id} source`);
    if (fact.note) {
      assert.equal(el.querySelector('[data-v25-info-note]')?.textContent.includes(fact.note), true, `${fact.id} note`);
    }
  }
  assert.equal(p.value('sys_vendor'), 'Test Vendor');
  assert.equal(p.value('serial'), DASH);
  assert.equal(p.value('cpu_hours'), DASH);
  assert.match(p.note('serial'), /root/i);
  noJunk(p.text());
});

test('values are formatted as in "My system": hours, dates, durations and a real zero', async () => {
  const p = await mount(snap());
  assert.equal(p.value('os_install_estimate'), '2024-05-10');
  assert.equal(p.value('uptime'), '1 d 1 h 1 min');
  assert.equal(p.value('battery_cycles'), '0');
  assert.deepEqual(p.rows('disk_hours').map((el) => p.valueOf(el)), ['12 345 h', '777 h']);
});

test('age facts: one row per disk, old readings marked, boot hours say they include sleep', async () => {
  const p = await mount(snap());
  const [first, second] = p.rows('disk_hours');
  assert.ok(first.textContent.includes('nvme0n1'));
  assert.ok(first.textContent.includes('read 2 h ago'));
  assert.ok(!first.textContent.includes(p.word('prov.stale')));
  assert.ok(second.textContent.includes('nvme1n1'));
  assert.ok(second.textContent.includes(p.word('prov.stale')));

  assert.equal(p.value('system_boot_hours'), '4 321 h');
  assert.match(p.note('system_boot_hours'), /sleep|suspend/i);
  noJunk(p.text());

  const es = await mount(snap(), { lang: 'es' });
  assert.match(es.note('system_boot_hours'), /suspen/i);
});

test('drivers: distribution, kernel and one row per device with its driver and version', async () => {
  const p = await mount(snap());
  assert.match(p.value('distro'), /Test Linux 44/);
  assert.match(p.value('kernel'), /7\.3\.9-test/);
  const drivers = p.rows('driver');
  assert.equal(drivers.length, 3);
  for (const [i, device] of ['Test RTX 9000', 'Test Wireless 7', 'Test HD Audio'].entries()) {
    assert.ok(drivers[i].textContent.includes(device), device);
  }
  assert.match(p.valueOf(drivers[0]), /nvidia/);
  assert.match(p.valueOf(drivers[0]), /610\.1/);
  assert.match(p.valueOf(drivers[1]), /mt7925e/);
  noJunk(p.text());
});

test('displays: one row per screen with its name and size, a dash when the size is unknown', async () => {
  const p = await mount(snap());
  const found = p.rows('display');
  assert.equal(found.length, 2);
  assert.ok(found[0].textContent.includes('eDP-1'));
  assert.match(p.valueOf(found[0]), /^2560\s*[×x]\s*1600$/);
  assert.ok(found[1].textContent.includes('HDMI-A-1'));
  assert.match(p.valueOf(found[1]), /^1920\s*[×x]\s*1080$/);

  const unknown = await mount(snap(), {
    replies: { listDisplays: () => Promise.resolve(screens([{ index: 0, id: 1, width: 0, primary: true, name: '' }])) },
  });
  assert.equal(unknown.rows('display').length, 1);
  assert.equal(unknown.valueOf(unknown.rows('display')[0]), DASH);
  noJunk(unknown.text());
});

test('a scaled screen shows whole numbers and is not called a resolution', async () => {
  // a 2560 x 1600 panel at 150 % reaches the page as fractions
  const scaled = [{ index: 0, id: 1, width: 2560 / 1.5, height: 1600 / 1.5, primary: true, name: 'eDP-1' }];
  const p = await mount(snap(), { replies: { listDisplays: () => Promise.resolve(screens(scaled)) } });
  assert.match(p.valueOf(p.rows('display')[0]), /^1707\s*[×x]\s*1067$/);
  assert.doesNotMatch(p.rows('display')[0].textContent, /resolution|native/i);
});

test('version comes from the snapshot and is a dash without one', async () => {
  const p = await mount(snap());
  assert.equal(p.value('version'), '9.8.7');
  p.page.update(snap({ version: undefined }));
  assert.equal(p.value('version'), DASH);
});

test('Secure Boot, memory date and GPU hours under load say "not exposed" and why', async () => {
  const labels = { secure_boot: /secure boot/i, memory_date: /memory/i, gpu_load_hours: /load/i };
  for (const snapshot of [snap(), undefined, snap({ provenance: null })]) {
    const p = await mount(snapshot);
    for (const id of NEVER_EXPOSED) {
      assert.equal(p.value(id), p.word('prov.conf.not_exposed'), id);
      assert.match(p.row(id).textContent, labels[id], `${id} label`);
      assert.ok(p.note(id).length > 4, `${id} gives a reason`);
      assert.doesNotMatch(p.row(id).textContent, /enabled|disabled|\d\s*h\b|\d{4}-\d\d/i, `${id} claims nothing`);
    }
  }
});

/* ---- states ---- */

test('loading: no snapshot and no replies yet shows dashes, no zeros and no error', async () => {
  const never = () => new Promise(() => {});
  const p = await mount(undefined, { replies: { getDrivers: never, listDisplays: never } });
  assert.ok(p.title().length > 0);
  assert.equal(p.value('version'), DASH);
  assert.equal(p.value('distro'), DASH);
  assert.equal(p.value('kernel'), DASH);
  for (const v of p.values()) assert.ok(v === DASH || v === p.word('prov.conf.not_exposed'), `value "${v}" while loading`);
  assert.equal(p.error('drivers'), '');
  assert.equal(p.error('displays'), '');
  noJunk(p.text());

  p.page.update(snap());
  assert.equal(p.value('sys_vendor'), 'Test Vendor', 'the snapshot shows up while the calls are still out');
  assert.equal(p.value('version'), '9.8.7');
});

test('empty: a system that reports nothing shows dashes, no zeros and no error', async () => {
  const p = await mount({ version: '9.8.7', provenance: null }, {
    replies: {
      getDrivers: () => Promise.resolve({ schema: 1, distro: {}, kernel: {}, drivers: [], asus: {} }),
      listDisplays: () => Promise.resolve(screens([])),
    },
  });
  assert.equal(p.value('version'), '9.8.7');
  assert.equal(p.value('distro'), DASH);
  assert.equal(p.value('kernel'), DASH);
  for (const v of p.values()) {
    assert.ok(v === DASH || v === '9.8.7' || v === p.word('prov.conf.not_exposed'), `value "${v}" with nothing to read`);
  }
  assert.equal(p.error('drivers'), '');
  assert.equal(p.error('displays'), '');
  noJunk(p.text());
});

const RAW = 'Traceback: /usr/lib/test/drivers.py line 3 E_BOOM';
const FAILURES = {
  'a rejected call': () => Promise.reject(new Error(RAW)),
  'a failed reply': () => Promise.resolve({ ok: false, err: RAW }),
  'a reply without the list': () => Promise.resolve({ ok: true }),
};

test('drivers that cannot be read: says so with Try again, keeps the rest, and recovers', async () => {
  for (const [name, fail] of Object.entries(FAILURES)) {
    let broken = true;
    const p = await mount(snap(), {
      replies: { getDrivers: () => (broken ? fail() : Promise.resolve(inventory())) },
    });
    assert.match(p.error('drivers'), /driver/i, `${name}: says what failed`);
    assert.doesNotMatch(p.text(), /Traceback|E_BOOM|drivers\.py/, `${name}: no internal detail`);
    const button = p.retry('drivers');
    assert.ok(button, `${name}: Try again`);
    assert.equal(button.tagName, 'BUTTON');
    assert.ok(button.textContent.trim().length > 0, 'the button is named');
    assert.equal(p.error('displays'), '', 'the other source is fine');
    assert.equal(p.rows('display').length, 2);
    assert.equal(p.value('sys_vendor'), 'Test Vendor');
    assert.equal(p.value('kernel'), DASH);
    assert.equal(p.rows('driver').length, 0);
    noJunk(p.text());

    p.page.update(snap());
    assert.ok(p.error('drivers'), 'a tick does not hide the failure');
    assert.equal(p.fake.count('getDrivers'), 1, 'a tick does not retry');

    broken = false;
    button.click();
    await flush();
    assert.equal(p.fake.count('getDrivers'), 2, `${name}: Try again reads again`);
    assert.equal(p.error('drivers'), '', `${name}: the failure goes away`);
    assert.equal(p.retry('drivers'), null);
    assert.equal(p.rows('driver').length, 3);
    assert.match(p.value('kernel'), /7\.3\.9-test/);
  }
});

test('displays that cannot be read: says so with Try again, keeps the rest, and recovers', async () => {
  for (const [name, fail] of Object.entries(FAILURES)) {
    let broken = true;
    const p = await mount(snap(), {
      replies: { listDisplays: () => (broken ? fail() : Promise.resolve(screens())) },
    });
    assert.match(p.error('displays'), /display|screen|monitor/i, `${name}: says what failed`);
    assert.doesNotMatch(p.text(), /Traceback|E_BOOM|drivers\.py/, `${name}: no internal detail`);
    const button = p.retry('displays');
    assert.ok(button, `${name}: Try again`);
    assert.equal(p.error('drivers'), '');
    assert.equal(p.rows('driver').length, 3);
    for (const el of p.rows('display')) assert.equal(p.valueOf(el), DASH);

    broken = false;
    button.click();
    await flush();
    assert.equal(p.fake.count('listDisplays'), 2);
    assert.equal(p.fake.count('getDrivers'), 1, 'only the failed source is read again');
    assert.equal(p.error('displays'), '');
    assert.equal(p.rows('display').length, 2);
  }
});

test('a bridge without the calls does not break the page', async () => {
  const p = await mount(snap(), { rog: {} });
  assert.equal(p.value('sys_vendor'), 'Test Vendor');
  assert.equal(p.value('version'), '9.8.7');
  assert.equal(p.value('kernel'), DASH);
  noJunk(p.text());
});

test('hardware text is shown as text, never as markup', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const p = await mount(snap({ provenance: { fields: [f('sys_vendor', 'machine', evil, 'text', 'hardware')] } }), {
    replies: {
      getDrivers: () => Promise.resolve(inventory({
        drivers: [{ category: 'gpu', device: evil, driver: evil, version: '1.0' }],
        kernel: { release: evil },
      })),
      listDisplays: () => Promise.resolve(screens([{ index: 0, width: 800, height: 600, name: evil }])),
    },
  });
  assert.equal(p.container.querySelectorAll('img').length, 0);
  assert.equal(p.value('sys_vendor'), evil);
  assert.equal(p.value('kernel'), evil);
  assert.ok(p.rows('driver')[0].textContent.includes(evil));
  assert.ok(p.rows('display')[0].textContent.includes(evil));
});

/* ---- calls and ticks ---- */

test('drivers and displays are read once per page, not per tick, and nothing is written', async () => {
  const p = await mount(undefined);
  for (let i = 0; i < 20; i += 1) p.page.update(snap());
  p.page.refreshLabels();
  await flush();
  assert.equal(p.fake.count('getDrivers'), 1);
  assert.equal(p.fake.count('listDisplays'), 1);
  for (const call of p.fake.calls) assert.ok(READ_CALLS.includes(call), `unexpected call ${call}`);
});

test('a page that is not on screen starts no calls, and reads once when it is shown', async () => {
  const p = await mount(snap(), { hidden: true });
  for (let i = 0; i < 3; i += 1) p.page.update(snap());
  p.page.refreshLabels();
  await flush();
  assert.deepEqual(p.fake.calls, [], 'hidden: nothing is asked for');
  assert.equal(p.value('sys_vendor'), 'Test Vendor', 'the snapshot facts need no call');

  p.container.hidden = false;
  p.page.update(snap());
  await flush();
  assert.equal(p.fake.count('getDrivers'), 1);
  assert.equal(p.fake.count('listDisplays'), 1);
  assert.equal(p.rows('driver').length, 3);
  assert.equal(p.rows('display').length, 2);

  for (const hidden of [true, false, true, false]) {
    p.container.hidden = hidden;
    p.page.update(snap());
  }
  await flush();
  assert.equal(p.fake.calls.length, 2, 'coming back reads nothing again');
});

test('update changes values in place instead of rebuilding the page', async () => {
  const p = await mount(snap());
  const all = () => p.container.querySelectorAll('[data-v25-info-row]');
  const before = all();
  p.page.update(snap({ provenance: { fields: fields({ uptime: 180122 }) }, version: '9.9.0' }));
  assert.equal(p.value('uptime'), '2 d 2 h 2 min');
  assert.equal(p.value('version'), '9.9.0');
  const after = all();
  assert.equal(after.length, before.length, 'no row is added or lost by a tick with the same facts');
  before.forEach((node, i) => assert.equal(after[i], node, `row ${node.getAttribute('data-v25-info-row')} is kept`));

  // the boot log is read in the background: its facts arrive on a later tick
  const kept = ['version', 'distro', 'kernel', 'secure_boot'].map((id) => [id, p.row(id)]);
  p.page.update(snap({
    provenance: { fields: [...fields(), f('boot_count', 'age', 41, 'count', 'kernel', { note: 'journal_retained' })] },
  }));
  assert.equal(p.value('boot_count'), '41');
  for (const [id, node] of kept) assert.equal(p.row(id), node, `${id} is kept`);
  assert.equal(p.rows('driver').length, 3);
  assert.equal(p.rows('display').length, 2);
});

/* ---- languages and copy ---- */

test('every text the page registers exists in the 8 languages', async () => {
  const before = new Set(Object.keys(createEnv().win.i18n.dump()));
  const p = await mount(snap(), { replies: { getDrivers: FAILURES['a failed reply'] } });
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

test('title, reasons, caveats and errors are translated in the 8 languages', async () => {
  const fail = FAILURES['a failed reply'];
  const seen = {};
  for (const lang of LANGS) {
    const ok = await mount(snap(), { lang });
    const bad = await mount(snap(), { lang, replies: { getDrivers: fail, listDisplays: fail } });
    for (const id of NEVER_EXPOSED) assert.equal(ok.value(id), ok.word('prov.conf.not_exposed'), `${id} in ${lang}`);
    seen[lang] = {
      title: ok.title(),
      secureBoot: ok.note('secure_boot'),
      memoryDate: ok.note('memory_date'),
      gpuLoad: ok.note('gpu_load_hours'),
      bootNote: ok.note('system_boot_hours'),
      driversError: bad.error('drivers'),
      displaysError: bad.error('displays'),
      retry: bad.retry('drivers')?.textContent.trim(),
    };
    for (const [name, value] of Object.entries(seen[lang])) assert.ok(value, `${name} in ${lang}`);
    for (const p of [ok, bad]) {
      noJunk(p.text());
      for (const text of p.texts()) {
        assert.doesNotMatch(text, /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, `raw key on screen in ${lang}`);
      }
    }
  }
  for (const lang of LANGS.slice(1)) {
    for (const name of Object.keys(seen.en)) {
      assert.notEqual(seen[lang][name], seen.en[name], `${name} is not left in English for ${lang}`);
    }
  }
});

test('refreshLabels switches language in place, without reading again', async () => {
  const fail = FAILURES['a failed reply'];
  for (const replies of [undefined, { getDrivers: fail }]) {
    const p = await mount(snap(), { replies });
    const nodes = p.container.querySelectorAll('[data-v25-info-row]');
    for (const lang of ['es', 'ja']) {
      p.win.i18n.set(lang);
      p.page.refreshLabels();
      await flush();
      const fresh = await mount(snap(), { lang, replies });
      assert.equal(p.text(), fresh.text(), lang);
    }
    const after = p.container.querySelectorAll('[data-v25-info-row]');
    assert.equal(after.length, nodes.length);
    nodes.forEach((node, i) => assert.equal(after[i], node, `row ${node.getAttribute('data-v25-info-row')} is kept`));
    assert.equal(p.fake.count('getDrivers'), 1);
    assert.equal(p.fake.count('listDisplays'), 1);
  }
});

test('page follows the existing look: known v25 classes and no pills', async () => {
  const known = read(RENDERER_DIR, 'styles', 'adw.css') + read(RENDERER_DIR, 'v25-graph.js');
  const fail = FAILURES['a failed reply'];
  for (const replies of [undefined, { getDrivers: fail, listDisplays: fail }]) {
    const p = await mount(snap(), { replies });
    const classed = p.container.querySelectorAll('[class]');
    assert.ok(classed.length > 0);
    for (const el of classed) {
      for (const cls of el.className.split(/\s+/).filter(Boolean)) {
        assert.match(cls, /^v25-/, `class ${cls}`);
        assert.doesNotMatch(cls, /pill|badge|chip/i, `status pill class ${cls}`);
        assert.match(known, new RegExp(`(?<![\\w-])${cls}(?![\\w-])`), `class ${cls} already exists`);
      }
    }
  }
});

/* ---- life cycle ---- */

test('destroy empties the page, leaves no timer or listener and ignores late replies', async () => {
  const answers = [];
  const later = () => new Promise((resolve, reject) => { answers.push({ resolve, reject }); });
  const p = await mount(snap(), { replies: { getDrivers: later, listDisplays: later } });
  assert.equal(answers.length, 2, 'both reads are out');
  p.page.update(snap());
  p.page.refreshLabels();
  p.page.destroy();
  answers[0].resolve(inventory());
  answers[1].reject(new Error('late'));
  await flush();
  assert.equal(p.container.children.length, 0, 'the container stays empty');
  assert.equal(p.timers.size, p.baseline.timers, 'no timer is left');
  // listeners on nodes the page removes die with them; these targets outlive the page
  const lasting = [p.win, p.doc, p.doc.body, p.doc.documentElement, p.container];
  const left = p.listeners.slice(p.baseline.listeners)
    .filter((l) => lasting.includes(l.target) || /^on[A-Z]/.test(l.type));
  assert.equal(left.length, 0, 'no listener or subscription is left');
  assert.equal(p.fake.calls.length, 2, 'no call after the two reads');
});
