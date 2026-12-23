'use strict';
// The card that says why the computer had to be turned off by force: what it shows and when.
//
// Interface these tests rely on (desktop/renderer/v25-last-shutdown.js):
//   window.RogV25LastShutdown: { createLastShutdownCard }
//   createLastShutdownCard({ document, window, container, t, storage }) -> { update(snapshot), refreshLabels(), destroy() }
//       It draws inside `container` and registers its own strings with window.i18n. It makes no call.
//       Everything it needs is snapshot.last_shutdown; update(null) means the readings were lost.
//       Time is measured with Date.now, performance.now or timers of the given window.
//   snapshot.last_shutdown: { state: 'checking' | 'none' | 'unknown' | 'forced' }, and when 'forced'
//       id, at (epoch seconds), cause ('memory' | 'heat' | 'battery' | 'graphics' | 'kernel' | 'unrecorded'),
//       probably, program, ram_from, ram_to,
//       samples [{ ts, ram, swap, cpu_temp, gpu_temp, battery, on_ac, top }]
//   Nothing to report: no visible text in the container (hidden attribute, or nothing drawn).
//   Elements, found by data-v25-shutdown="...": cause, advice (what to do), minutes (the memory and
//   temperature of the last minutes, as text; a chart may be added), dismiss (a button).
//   Dismissing is remembered in `storage` by incident id.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const RENDERER = path.resolve(__dirname, '..', 'renderer');
const MODULE = path.join(RENDERER, 'v25-last-shutdown.js');
const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const CAUSES = ['memory', 'heat', 'battery', 'graphics', 'kernel', 'unrecorded'];
const AT = new Date(2026, 11, 22, 20, 13, 5).getTime() / 1000;

/* ---------- a small DOM ---------- */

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

function createDocument() {
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
      const key = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attrs[key(k)],
        set: (_, k, v) => { this.attrs[key(k)] = String(v); return true; },
      });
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
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get type() { return this.attrs.type || ''; }
    set type(v) { this.attrs.type = String(v); }
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    hasAttribute(n) { return this.getAttribute(n) !== null; }
    removeAttribute(n) { delete this.attrs[n]; }
    insertBefore(node, ref) {
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) if (typeof n === 'string') this.nodes.push({ text: n }); else this.appendChild(n); }
    removeChild(node) { this.nodes = this.nodes.filter((n) => n !== node); node.parentNode = null; return node; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      this.append(...nodes);
    }
    get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : n.text)).join(''); }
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
        if (!/\/\s*$/.test(m[3]) && !['input', 'br', 'hr', 'img'].includes(m[2].toLowerCase())) stack.push(el);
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
  }
  const body = new El('body');
  doc = {
    body,
    documentElement: new El('html', { lang: 'en' }),
    activeElement: body,
    readyState: 'complete',
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s),
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, visible: function visible(el) { return el.hidden ? '' : el.nodes.map((n) => (n instanceof El ? visible(n) : n.text)).join(' '); } };
}

function memoryStorage() {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
}

/* ---------- the card ---------- */

function mount({ storage = memoryStorage() } = {}) {
  assert.ok(fs.existsSync(MODULE), 'desktop/renderer/v25-last-shutdown.js is missing');
  const { doc, visible } = createDocument();
  const timers = [];
  let now = 1000;
  const win = {
    document: doc,
    localStorage: memoryStorage(),
    navigator: { language: 'en' },
    console,
    setTimeout: (fn, ms) => timers.push({ fn, at: now + (ms || 0) }),
    setInterval: (fn, ms) => timers.push({ fn, at: now + ms, every: ms }),
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    clearInterval: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
  };
  win.window = win;
  vm.createContext(win);
  const load = (file) => vm.runInContext(fs.readFileSync(file, 'utf8'), win, { filename: pathToFileURL(file).href });
  vm.runInContext('Date.now = () => __now()', Object.assign(win, { __now: () => now }));
  win.performance = { now: () => now };
  load(path.join(RENDERER, 'i18n.js'));
  load(MODULE);
  win.i18n.set('en');
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const card = win.RogV25LastShutdown.createLastShutdownCard({ document: doc, window: win, container, t: win.t, storage });
  const find = (name) => container.querySelector(`[data-v25-shutdown="${name}"]`);
  return {
    win,
    card,
    container,
    storage,
    find,
    update: (report) => card.update(report === null ? null : { last_shutdown: report }),
    text: () => visible(container).replace(/\s+/g, ' ').trim(),
    part: (name) => (find(name) ? visible(find(name)).replace(/\s+/g, ' ').trim() : ''),
    advance(ms) {
      const end = now + ms;
      for (let i = 0; i < timers.length && i < 500; i += 1) {
        const timer = timers[i];
        if (!timer.fn || timer.at > end) continue;
        now = timer.at;
        timer.fn();
        if (timer.every) timers.push({ ...timer, at: now + timer.every });
      }
      now = end;
    },
    lang(code) { win.i18n.set(code); card.refreshLabels(); },
    click(el) {
      const event = { type: 'click', target: el, preventDefault() {}, stopPropagation() {} };
      for (let c = el; c; c = c.parentNode) {
        for (const fn of [...(c.listeners.click || [])]) fn({ ...event, currentTarget: c });
        if (c.onclick) c.onclick({ ...event, currentTarget: c });
      }
    },
  };
}

function forced(over = {}) {
  const samples = Array.from({ length: 24 }, (_, i) => ({
    ts: AT - 5 * (23 - i), ram: i < 12 ? 40 : 40 + Math.round(((i - 11) * 34) / 12), swap: 5,
    cpu_temp: 72, gpu_temp: 55, battery: 80, on_ac: true, top: ['testrunner', 'browser', 'editor'],
  }));
  return {
    state: 'forced', id: 'incident-0001', at: AT, cause: 'memory', probably: true,
    program: 'testrunner', ram_from: 40, ram_to: 74, samples, ...over,
  };
}

const quiet = (cause, over = {}) => forced({ cause, program: null, ram_from: null, ram_to: null, ...over });

test('nothing to report draws no card', () => {
  const app = mount();
  assert.equal(app.text(), '', 'before the first snapshot');
  app.update({ state: 'none' });
  assert.equal(app.text(), '');
  app.card.update({});
  app.update(null);
  assert.equal(app.text(), '');
});

test('a forced shutdown says when, why, what the last minutes showed and what to do', () => {
  const app = mount();
  app.update(forced());
  const text = app.text();
  assert.match(text, /forc/i);
  assert.match(text, /20:13|8:13/);
  assert.match(text, /22/);
  assert.match(app.part('cause'), /probably/i);
  assert.match(app.part('cause'), /memory/i);
  assert.match(app.part('cause'), /40\s?%.*74\s?%/);
  assert.match(app.part('cause'), /testrunner/);
  for (const value of [/40/, /74/, /72/]) assert.match(app.part('minutes'), value);
  assert.ok(app.part('advice').length > 10, 'says what to do');
  assert.ok(!text.includes('incident-0001'), 'no internal id on screen');
  app.update(quiet('heat', { id: 'incident-0003', probably: false }));
  assert.doesNotMatch(app.part('cause'), /probably/i);
});

test('without evidence it says the cause was not recorded and what was normal', () => {
  const app = mount();
  const samples = forced().samples.map((s) => ({ ...s, ram: 41 }));
  app.update(quiet('unrecorded', { probably: false, samples }));
  assert.match(app.part('cause'), /The cause was not recorded/);
  for (const value of [/41/, /72/, /80/]) assert.match(app.text(), value);
  const empty = samples.map((s) => ({ ...s, ram: null, cpu_temp: null, gpu_temp: null, battery: null, on_ac: null }));
  for (const list of [empty, []]) {
    app.update(quiet('unrecorded', { id: `incident-${list.length}-missing`, probably: false, samples: list }));
    assert.match(app.part('cause'), /The cause was not recorded/);
    assert.doesNotMatch(app.text(), /\bnull\b|\bundefined\b|\bNaN\b|(^| )0 ?(%|°C)/);
  }
});

test('a program name is shown as text, never as markup', () => {
  const app = mount();
  app.update(forced({ program: '<img src=x>' }));
  assert.match(app.part('cause'), /<img src=x>/);
  assert.ok(app.container.querySelector('img') === null);
  // memory can also be known from the system alone, with no percentages and no program
  app.update(quiet('memory', { id: 'incident-no-figures' }));
  assert.match(app.part('cause'), /memory/i);
  assert.doesNotMatch(app.text(), /\{\w*\}|\bnull\b|\bundefined\b/);
});

test('checking does not look like loading for ever, and could not tell never claims forced', () => {
  const app = mount();
  app.update({ state: 'checking' });
  const checking = app.text();
  assert.ok(checking, 'says it is checking');
  assert.doesNotMatch(checking, /turned off by force/i);
  for (let i = 0; i < 12; i += 1) {
    app.advance(1000);
    app.update({ state: 'checking' });
  }
  assert.notEqual(app.text(), checking, 'after 10 s it says something else');
  assert.doesNotMatch(app.text(), /turned off by force/i);
  app.update({ state: 'unknown' });
  assert.ok(app.text() && app.text() !== checking);
  assert.doesNotMatch(app.text(), /turned off by force/i);
});

test('the card stays until dismissed and shows each incident once', () => {
  const app = mount();
  app.update(forced());
  const button = app.find('dismiss');
  assert.ok(button && button.tagName === 'BUTTON', 'a real button, reachable with the keyboard');
  assert.equal(button.getAttribute('type'), 'button');
  assert.ok((button.textContent || button.getAttribute('aria-label') || '').trim(), 'with a name');
  app.update(forced());
  assert.ok(app.find('dismiss') === button, 'an identical reading does not rebuild it (focus is kept)');
  app.update(null); // the readings stop: nothing breaks
  app.update(forced());
  app.click(app.find('dismiss'));
  assert.equal(app.text(), '');
  app.update(forced());
  app.lang('es');
  assert.equal(app.text(), '');
  const reopened = mount({ storage: app.storage });
  reopened.update(forced());
  assert.equal(reopened.text(), '', 'still dismissed after restarting the app');
  reopened.update(forced({ id: 'incident-0002' }));
  assert.match(reopened.text(), /forc/i);
  const broken = mount({ storage: { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } } });
  broken.update(forced());
  broken.click(broken.find('dismiss'));
  assert.equal(broken.text(), '', 'storage that fails still lets it be closed');
});

test('every state and cause is written in the 8 languages', () => {
  const app = mount();
  const reports = [{ state: 'checking' }, { state: 'unknown' }, ...CAUSES.map((c) => (c === 'memory' ? forced() : quiet(c, { id: `incident-${c}` })))];
  const english = [];
  for (const lang of LANGS) {
    const causes = new Set();
    const advice = new Set();
    reports.forEach((report, i) => {
      app.update(report);
      app.lang(lang);
      const text = app.text();
      assert.ok(text, `${lang} ${report.state} ${report.cause || ''}`);
      assert.doesNotMatch(text, /\{\w*\}|\bundefined\b|\bnull\b|\bNaN\b|[Ss]hutdown\w*\.[a-z]|v25\./, `${lang} ${report.cause || report.state}`);
      const parts = report.cause ? [text, app.part('cause'), app.part('advice')] : [text];
      if (lang === 'en') english[i] = parts;
      else parts.forEach((part, n) => assert.notEqual(part, english[i][n], `${lang} ${report.cause || report.state} is still English`));
      if (report.cause) {
        causes.add(app.part('cause'));
        advice.add(app.part('advice'));
        assert.ok(app.part('advice'), `${lang} ${report.cause} says what to do`);
      }
    });
    assert.equal(causes.size, CAUSES.length, `${lang}: each cause reads differently`);
    assert.ok(advice.size >= 4, `${lang}: the advice follows the cause`);
  }
});
