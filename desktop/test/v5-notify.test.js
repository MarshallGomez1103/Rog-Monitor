'use strict';
// Messages in one corner: what a person sees and can do with them.
//
// Interface these tests rely on (desktop/renderer/v25-notify.js):
//   window.RogV25Notify: { notify({kind, title, detail?, action?: {label, onClick}, key?}) -> {close()}, closeAll() }
//   The messages are drawn inside document.body; each one holds one element with role=status (role=alert
//   for an error) with its texts, an optional action button and a button named with common.close.
//   Time is measured with Date.now and setTimeout. Escape is read with a keydown listener on window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const RENDERER = path.resolve(__dirname, '..', 'renderer');
const MODULE = path.join(RENDERER, 'v25-notify.js');
const CSS = path.join(RENDERER, 'styles', 'v25-notify.css');

/* ---------- a small page: elements, focus, events with capture and bubbling, one fake clock ---------- */

function createPage() {
  const clock = { now: 1000, timers: [], id: 0 };
  let doc;
  class Target {
    constructor() { this.listeners = []; this.parentNode = null; }
    addEventListener(type, fn, capture) { this.listeners.push({ type, fn, capture: capture === true || Boolean(capture?.capture) }); }
    removeEventListener(type, fn) { this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn); }
  }
  const win = new Target();
  function dispatch(target, type, init = {}, bubbles = true) {
    const chain = [];
    for (let n = target; n; n = n.parentNode) chain.push(n);
    let stopped = false;
    let now = false;
    const event = {
      type, target, ...init, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
      stopImmediatePropagation() { stopped = true; now = true; },
    };
    const run = (node, capture) => {
      for (const l of [...node.listeners]) if (!now && l.type === type && l.capture === capture) l.fn.call(node, event);
    };
    for (const n of [...chain].reverse()) { if (stopped) return event; run(n, true); }
    for (const n of bubbles ? chain : [target]) { if (stopped) return event; run(n, false); }
    return event;
  }
  class El extends Target {
    constructor(tag) { super(); this.tagName = String(tag).toUpperCase(); this.attrs = {}; this.nodes = []; this.html = ''; this.own = ''; }
    get children() { return this.nodes; }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    set type(v) { this.attrs.type = String(v); }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    getAttribute(n) { return Object.hasOwn(this.attrs, n) ? this.attrs[n] : null; }
    set innerHTML(v) { this.textContent = ''; this.html = String(v); }
    get innerHTML() { return this.html; }
    set textContent(v) { for (const n of this.nodes) n.parentNode = null; this.nodes = []; this.html = ''; this.own = String(v ?? ''); }
    get textContent() { return this.own + this.nodes.map((n) => n.textContent).join(''); }
    appendChild(node) { node.remove(); node.parentNode = this; this.nodes.push(node); return node; }
    append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
    remove() {
      const parent = this.parentNode;
      if (!parent) return;
      if (this.contains(doc.activeElement)) { dispatch(doc.activeElement, 'focusout', { relatedTarget: null }); doc.activeElement = doc.body; }
      parent.nodes = parent.nodes.filter((n) => n !== this);
      this.parentNode = null;
    }
    contains(node) { for (let c = node; c; c = c.parentNode) if (c === this) return true; return false; }
    get isConnected() { return doc.documentElement.contains(this); }
    getClientRects() { for (let c = this; c; c = c.parentNode) if (Object.hasOwn(c.attrs || {}, 'hidden')) return []; return [1]; }
    all() { return this.nodes.flatMap((n) => [n, ...n.all()]); }
    querySelectorAll(selector) {
      const [, name, value] = /^\[([\w-]+)="([^"]*)"\]$/.exec(selector) || [];
      assert.ok(name, `the small page only knows [name="value"] selectors, not ${selector}`);
      return this.all().filter((n) => n.getAttribute(name) === value);
    }
    focus() {
      const old = doc.activeElement;
      if (old === this) return;
      doc.activeElement = this;
      if (old) dispatch(old, 'focusout', { relatedTarget: this });
      dispatch(this, 'focusin', { relatedTarget: old });
    }
    click() { dispatch(this, 'click'); }
  }
  doc = new Target();
  doc.parentNode = win;
  doc.documentElement = new El('html');
  doc.documentElement.parentNode = doc;
  doc.body = new El('body');
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new El(tag);
  doc.querySelectorAll = (s) => doc.documentElement.querySelectorAll(s);
  doc.querySelector = () => null;
  doc.readyState = 'complete';
  return { win, doc, clock, dispatch };
}

function mount() {
  assert.ok(fs.existsSync(MODULE), 'desktop/renderer/v25-notify.js is missing');
  const { win, doc, clock, dispatch } = createPage();
  Object.assign(win, {
    window: win, document: doc, console,
    localStorage: { getItem: () => null, setItem() {} },
    navigator: { language: 'en' },
    setTimeout: (fn, ms) => { clock.id += 1; clock.timers.push({ id: clock.id, fn, at: clock.now + (ms || 0) }); return clock.id; },
    clearTimeout: (id) => { clock.timers = clock.timers.filter((t) => t.id !== id); },
    __now: () => clock.now,
  });
  vm.createContext(win);
  vm.runInContext('Date.now = () => __now()', win);
  const load = (file) => vm.runInContext(fs.readFileSync(file, 'utf8'), win, { filename: pathToFileURL(file).href });
  load(path.join(RENDERER, 'i18n.js'));
  load(path.join(RENDERER, 'v25-icons.js'));
  load(MODULE);
  win.i18n.set('en');

  const all = () => doc.documentElement.all();
  const lives = () => all().filter((n) => ['status', 'alert'].includes(n.getAttribute('role')));
  const liveOf = (title) => {
    const found = lives().find((n) => n.textContent.includes(title));
    assert.ok(found, `no message "${title}" on screen`);
    return found;
  };
  const button = (title, name) => {
    const found = liveOf(title).parentNode.all().find((n) => n.tagName === 'BUTTON' && (n.getAttribute('aria-label') || n.textContent) === name);
    assert.ok(found, `no "${name}" button on "${title}"`);
    return found;
  };
  return {
    win, doc, dispatch, liveOf, button, all,
    notify: (m) => win.RogV25Notify.notify(m),
    shown: () => lives().map((n) => n.textContent),
    card: (title) => liveOf(title).parentNode,
    advance(ms) {
      const end = clock.now + ms;
      for (;;) {
        const next = clock.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        clock.timers = clock.timers.filter((t) => t !== next);
        clock.now = next.at;
        next.fn();
      }
      clock.now = end;
    },
    escape: () => dispatch(doc.activeElement, 'keydown', { key: 'Escape' }),
    add(tag, attrs = {}) {
      const el = doc.createElement(tag);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
      doc.body.appendChild(el);
      return el;
    },
  };
}

test('a message shows its title and detail with a Close button, and an error is announced as an alert', () => {
  const page = mount();
  page.notify({ kind: 'ok', title: 'Moved to the trash', detail: 'video.mp4' });
  page.notify({ kind: 'error', title: 'Could not close it' });
  assert.deepEqual(page.shown(), ['Moved to the trashvideo.mp4', 'Could not close it']);
  assert.equal(page.liveOf('Moved').getAttribute('role'), 'status');
  assert.equal(page.liveOf('Could not').getAttribute('role'), 'alert');
  page.button('Moved', 'Close').click();
  assert.deepEqual(page.shown(), ['Could not close it']);
});

test('four messages leave three and the oldest leaves', () => {
  const page = mount();
  for (const title of ['one', 'two', 'three', 'four']) page.notify({ kind: 'info', title });
  assert.deepEqual(page.shown(), ['two', 'three', 'four']);
  page.win.RogV25Notify.closeAll();
  assert.deepEqual(page.shown(), []);
});

test('the same key shows one message and pushes no other one out', () => {
  const page = mount();
  const first = page.notify({ title: 'update 10 %', key: 'update' });
  page.notify({ title: 'two' });
  page.notify({ title: 'three' });
  page.notify({ title: 'update 90 %', key: 'update' });
  assert.deepEqual(page.shown(), ['two', 'three', 'update 90 %']);
  first.close();
  assert.deepEqual(page.shown(), ['two', 'three', 'update 90 %'], 'the replaced handle closes nothing else');
  page.escape();
  assert.deepEqual(page.shown(), ['two', 'three'], 'Escape still closes the newest one');
});

test('a message leaves after 5 seconds, or after 8 when it has a button', () => {
  const page = mount();
  page.notify({ title: 'plain' });
  page.notify({ title: 'with button', action: { label: 'Undo', onClick() {} } });
  page.advance(4999);
  assert.equal(page.shown().length, 2);
  page.advance(1);
  assert.equal(page.shown().length, 1);
  page.advance(2999);
  assert.equal(page.shown().length, 1);
  page.advance(1);
  assert.equal(page.shown().length, 0);
});

test('the clock stops while the pointer or the focus is on a message', () => {
  const page = mount();
  const elsewhere = page.add('button');
  page.notify({ title: 'read me' });
  const card = page.card('read me');
  page.advance(3000);
  page.dispatch(card, 'mouseenter', {}, false);
  page.advance(60000);
  assert.equal(page.shown().length, 1, 'still there under the pointer');
  page.button('read me', 'Close').focus();
  page.dispatch(card, 'mouseleave', {}, false);
  page.advance(60000);
  assert.equal(page.shown().length, 1, 'still there with the focus on it');
  elsewhere.focus();
  page.advance(1999);
  assert.equal(page.shown().length, 1);
  page.advance(1);
  assert.equal(page.shown().length, 0, 'only the 2 s that were left');
});

test('Escape closes only the newest message and nothing else hears it', () => {
  const page = mount();
  let heard = 0;
  page.doc.addEventListener('keydown', () => { heard += 1; });
  page.notify({ title: 'older' });
  page.notify({ title: 'newer' });
  assert.equal(page.escape().defaultPrevented, true);
  assert.deepEqual(page.shown(), ['older']);
  assert.equal(heard, 0);
  const menu = page.add('div', { role: 'menu' });
  page.escape();
  assert.deepEqual(page.shown(), ['older'], 'an open menu goes first');
  assert.equal(heard, 1);
  menu.setAttribute('hidden', '');
  page.escape();
  assert.deepEqual(page.shown(), []);
  assert.equal(page.escape().defaultPrevented, false, 'with no message Escape passes');
  assert.equal(heard, 2);
});

test('the button runs its action once and closes; text from outside is never read as HTML', () => {
  const page = mount();
  const evil = '<img src=x onerror=alert(1)>';
  let runs = 0;
  page.notify({ kind: 'warn', title: evil, detail: evil, action: { label: evil, onClick: () => { runs += 1; } } });
  assert.equal(page.shown()[0], evil + evil);
  assert.ok(page.all().every((n) => !n.innerHTML.includes('onerror')), 'outside text reached innerHTML');
  const action = page.button(evil, evil);
  action.click();
  action.click();
  assert.equal(runs, 1);
  assert.deepEqual(page.shown(), []);
});

test('closing a message that has the focus puts the focus back where it was', () => {
  const page = mount();
  const from = page.add('button');
  from.focus();
  page.notify({ title: 'first' });
  page.button('first', 'Close').focus();
  page.escape();
  assert.ok(page.doc.activeElement === from);
});

test('the stack sits 360 wide in the corner and only moves when motion is allowed', () => {
  assert.ok(fs.existsSync(CSS), 'desktop/renderer/styles/v25-notify.css is missing');
  const css = fs.readFileSync(CSS, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.v25-notes\s*\{[^}]*right:\s*16px;[^}]*bottom:\s*16px;[^}]*width:\s*360px/);
  const [before, motion] = css.split('@media (prefers-reduced-motion: no-preference)');
  assert.ok(motion && motion.includes('animation'), 'no entrance movement inside the motion query');
  assert.ok(!/animation|transition|@keyframes/.test(before), 'movement outside the motion query');
});
