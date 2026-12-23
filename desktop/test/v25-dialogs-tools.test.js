'use strict';
// The Overlay, Power Center (with Advanced), Diagnostics and Long-term history dialogs, seen by a user.
//
// Harness: the real index.html markup and stylesheets in a small DOM, the real i18n, helpers and the
// four dialog scripts, a fake window.rog and a clock that only the test moves. app.js is not loaded.
//
// Smallest interface these tests rely on:
//  - The four scripts keep working with the globals of app.js they use today: $, t, toast, closeControlMenus,
//    rogChoiceDialog, rogConfirm, lastStats, drawChart, wireChartHover, makeDraggable.
//  - Dialog ids stay (#overlay-modal, #power-modal, #diag-modal, #lt-history-modal), and so do the ids of
//    their controls. New nodes are created by the four scripts (index.html and i18n.js stay as they are).
//  - A read that failed or has not answered after 10 s shows, visible in the dialog, a sentence such as
//    "... could not be read / loaded / checked" or "... did not answer", with no error text from the
//    reply in it, and an enabled button "Try again" that reads again.
//  - While the Power Center waits, the tab on screen says it is loading (or reading, or checking); a
//    failure message uses none of those three words.
//  - The Overlay message names what was not read: the monitors (or screen), or FPS / game mode / MangoHud.
//  - The control that starts the keyboard test is not stretched over the keys.
//  - Choices are .v25-seg buttons inside .v25-segs, the chosen one also .on; Apply is .v25-btn.sug, Factory reset .v25-btn.dang,
//    Try again .v25-btn.
//  - The colours of the keyboard test (keys and anything laid over them) are written as hex, rgb(), var()
//    or color-mix(in srgb, ...), so the contrast can be computed here.
//  - The demo replies of scripts/visual-regression.py answer every read of the four dialogs.
//
// Existing tests that stay as they are and limit the solution: history-longterm.test.js runs the history
// script with no setTimeout at all and expects t('lt.load_failed', { err }) to be asked for (a string
// registered without {err} shows none of it); renderer-core-ui.test.js expects #power-unavail to be
// shown with style.display "block" on a computer without power control. In history-longterm.test.js,
// createElement returns the dialog itself (so a new button there belongs in the markup of build()) and
// classList has no toggle. a11y.test.js knows the range buttons by their first class, hist-seg-btn, and
// wants any new button in a template to carry its name there (text, data-i18n or aria-label).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
const THEMES = ['neon', 'dark', 'light'];
const DIALOGS = ['overlay-modal', 'power-modal', 'diag-modal', 'lt-history-modal'];
const SHEET = 'styles/v25-dialogs-tools.css';
const SCRIPTS = ['i18n.js', 'v25-i18n.js', 'ui-utils.js', 'capability-reasons.js', 'overlay-metrics.js',
  'overlay-view.js', 'overlay-prefs.js', 'history-longterm.js', 'overlay-editor.js', 'power.js', 'diagnostics.js'];

const UNREAD = /(could ?not|couldn[’']t|cannot|can not|can[’']t)\s+(\w+\s+){0,2}?(read|load|check|reach|get|fetch)|unable to (read|load|check|get)|(did|does) not (answer|reply|respond)|no (answer|reply|response)|not answering|taking too long/i;
const LOADING = /loading|reading|checking/i;
const INTERNAL = /ENOENT|EACCES|PermissionError|Traceback|\/opt\/|\/sys\/|\/home\/|rog_monitor|undefined|\bnull\b|\[object/;

/* ---------- stylesheets ---------- */

// Flat rules of a sheet, in order. At-rules (media queries, keyframes) are left out.
function parseSheet(file) {
  const css = fs.readFileSync(path.join(RENDERER, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let depth = 0;
  let head = '';
  let body = '';
  for (const ch of css) {
    if (ch === '{') {
      depth += 1;
      if (depth > 1) body += ch;
    } else if (ch === '}') {
      depth -= 1;
      if (depth > 0) body += ch;
      else {
        if (!head.trim().startsWith('@')) rules.push({ file, selectors: splitTop(head, ','), body });
        head = '';
        body = '';
      }
    } else if (depth) body += ch;
    else if (ch === ';') head = '';
    else head += ch;
  }
  return rules;
}

// Splits at a separator that is not inside parentheses or quotes.
function splitTop(text, sep) {
  const out = [''];
  let depth = 0;
  let quote = '';
  for (const ch of text) {
    if (quote) { if (ch === quote) quote = ''; } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    else if (ch === sep && !depth) { out.push(''); continue; }
    out[out.length - 1] += ch;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

const declarations = (body) => splitTop(body, ';').map((line) => {
  const at = line.indexOf(':');
  const raw = line.slice(at + 1).trim();
  return [line.slice(0, at).trim(), raw.replace(/\s*!important$/, ''), /!important$/.test(raw)];
});

const LINKS = [...HTML.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
const BY_PROPERTY = new Map();
let order = 0;
for (const rule of LINKS.flatMap(parseSheet)) {
  for (const [prop, value, important] of declarations(rule.body)) {
    if (!BY_PROPERTY.has(prop)) BY_PROPERTY.set(prop, []);
    for (const selector of rule.selectors) BY_PROPERTY.get(prop).push({ selector, value, important, order: (order += 1) });
  }
}

/* ---------- selectors ---------- */

const COMPOUND = /:not\([^)]*\)|:root|::?[\w-]+(\([^)]*\))?|\[[^\]]*\]|[#.][\w-]+|[a-zA-Z][\w-]*|\*/g;

function matchesCompound(el, compound) {
  return (compound.match(COMPOUND) || []).every((p) => {
    if (p === '*') return true;
    if (p === ':root') return el.tagName === 'HTML';
    if (p.startsWith(':not(')) return !matchesSelector(el, p.slice(5, -1));
    if (p.startsWith(':')) return false; // a state nobody is in while the test looks
    if (p.startsWith('#')) return el.id === p.slice(1);
    if (p.startsWith('.')) return el.classes().includes(p.slice(1));
    if (p.startsWith('[')) {
      const [, name, value] = /\[\s*([\w-]+)(?:\s*=\s*["']?([^"'\]]*)["']?)?/.exec(p);
      return el.getAttribute(name) !== null && (value === undefined || el.getAttribute(name) === value);
    }
    return el.tagName === p.toUpperCase();
  });
}

function matchesSelector(el, selector) {
  const parts = selector.trim().replace(/\s*([>+~])\s*/g, ' $1 ').split(/\s+(?![^[(]*[\])])/);
  if (parts.includes('+') || parts.includes('~') || !matchesCompound(el, parts.pop())) return false;
  let node = el.parentNode;
  while (parts.length) {
    const part = parts.pop();
    if (part === '>') {
      if (!node || !matchesCompound(node, parts.pop())) return false;
    } else {
      while (node && !matchesCompound(node, part)) node = node.parentNode;
      if (!node) return false;
    }
    node = node.parentNode;
  }
  return true;
}

function specificity(selector) {
  const flat = selector.replace(/:not\(([^)]*)\)/g, ' $1');
  const count = (re) => (flat.match(re) || []).length;
  return count(/#[\w-]+/g) * 10000 + count(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) * 100
    + count(/(^|[\s>+~])[a-zA-Z][\w-]*/g);
}

/* ---------- computed style ---------- */

// The declared value that wins on this element, or null.
function declared(el, prop) {
  let best = null;
  const beats = (a) => !best || a.important - best.important > 0
    || (a.important === best.important && (a.weight - best.weight || a.order - best.order) > 0);
  for (const d of BY_PROPERTY.get(prop) || []) {
    if (!matchesSelector(el, d.selector)) continue;
    const hit = { ...d, weight: specificity(d.selector) };
    if (beats(hit)) best = hit;
  }
  const inline = el.style[prop];
  if (inline && !(best && best.important)) return String(inline);
  return best ? best.value : null;
}

const CONTROL = ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OPTION'];

// Inherited property; form controls do not inherit these from their parent.
function inherited(el, prop, initial) {
  for (let n = el; n; n = n.parentNode) {
    const value = declared(n, prop);
    if (value && value !== 'inherit') return value;
    if (!value && CONTROL.includes(n.tagName)) return initial;
  }
  return initial;
}

function fontSize(el) {
  if (!el) return 16;
  const value = declared(el, 'font-size') || /(\d*\.?\d+(px|rem|em))/.exec(declared(el, 'font') || '')?.[1];
  const parent = () => fontSize(el.parentNode);
  if (value && value !== 'inherit') {
    const n = parseFloat(value);
    if (value.endsWith('rem')) return n * (el.parentNode ? fontSize(root(el)) : 16);
    if (value.endsWith('em')) return n * parent();
    if (value.endsWith('%')) return (n / 100) * parent();
    if (value.endsWith('px')) return n;
    return parent();
  }
  if (!value && CONTROL.includes(el.tagName)) return 13.33;
  if (el.tagName === 'SMALL') return parent() * 0.83;
  return parent();
}

const root = (el) => (el.parentNode ? root(el.parentNode) : el);

function resolveVars(el, value, depth = 0) {
  assert.ok(depth < 10, `var() loop in "${value}"`);
  const at = value.indexOf('var(');
  if (at < 0) return value;
  let open = 0;
  let end = at + 3;
  for (; end < value.length; end += 1) {
    if (value[end] === '(') open += 1;
    if (value[end] === ')') { open -= 1; if (!open) break; }
  }
  const [name, ...fallback] = splitTop(value.slice(at + 4, end), ',');
  let found = null;
  for (let n = el; n && !found; n = n.parentNode) found = declared(n, name);
  return resolveVars(el, value.slice(0, at) + (found || fallback.join(',') || 'transparent') + value.slice(end + 1), depth + 1);
}

// [r, g, b, alpha] of a CSS colour.
function colour(el, raw) {
  const value = resolveVars(el, String(raw)).trim();
  if (value === 'transparent' || value === 'none') return [0, 0, 0, 0];
  if (value === 'black') return [0, 0, 0, 1];
  if (value === 'white') return [255, 255, 255, 1];
  let m = /^#([0-9a-f]{3,8})$/i.exec(value);
  if (m) {
    const hex = m[1].length < 6 ? [...m[1]].map((c) => c + c).join('') : m[1];
    const [r, g, b, a = 255] = hex.match(/../g).map((x) => parseInt(x, 16));
    return [r, g, b, a / 255];
  }
  m = /^rgba?\(([^)]*)\)$/.exec(value);
  if (m) {
    const n = m[1].match(/[\d.]+%?/g).map((x) => (x.endsWith('%') ? parseFloat(x) / 100 : Number(x)));
    return [n[0], n[1], n[2], n[3] === undefined ? 1 : n[3]];
  }
  m = /^color-mix\(\s*in srgb\s*,([\s\S]*)\)$/.exec(value);
  if (m) {
    const stops = splitTop(m[1], ',').map((s) => {
      const p = /\s+([\d.]+)%$/.exec(s);
      return { c: colour(el, p ? s.slice(0, p.index) : s), p: p ? Number(p[1]) / 100 : null };
    });
    const [x, y] = stops;
    const wx = x.p ?? (y.p === null ? 0.5 : 1 - y.p);
    const wy = y.p ?? 1 - wx;
    const alpha = x.c[3] * wx + y.c[3] * wy;
    const rgb = [0, 1, 2].map((i) => (alpha ? (x.c[i] * x.c[3] * wx + y.c[i] * y.c[3] * wy) / alpha : 0));
    return [...rgb, alpha / Math.max(1, wx + wy)];
  }
  return assert.fail(`colour this test cannot compute: "${value}"`);
}

const over = (front, back) => [0, 1, 2].map((i) => front[i] * front[3] + back[i] * (1 - front[3])).concat(1);
const luminance = (c) => {
  const [r, g, b] = c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const background = (el) => colour(el, declared(el, 'background-color') || declared(el, 'background') || 'transparent');
const opacity = (el) => Number(declared(el, 'opacity') ?? 1);

function shown(el) {
  for (let n = el; n; n = n.parentNode) {
    if (n.hidden || declared(n, 'display') === 'none') return false;
  }
  return true;
}

const zero = (value) => value !== null && parseFloat(value) === 0;

// Visible layers stretched over their box inside the dialog, other than the element and its parents.
const stretched = (el, dialog) => dialog.querySelectorAll('*').filter((layer) => !layer.contains(el)
  && ['absolute', 'fixed'].includes(declared(layer, 'position'))
  && (zero(declared(layer, 'inset')) || ['top', 'left', 'right', 'bottom'].every((s) => zero(declared(layer, s))))
  && shown(layer));

// Contrast of an element's text as painted, including anything stretched over it inside the dialog.
function contrastOf(el, dialog) {
  const chain = [];
  for (let n = el; n; n = n.parentNode) chain.push(n);
  // what is behind the first opaque surface (the page wallpaper) does not show through
  const layers = [];
  for (const n of chain) {
    const c = background(n);
    if (c[3] > 0) layers.unshift([c, n]);
    if (c[3] >= 0.999) break;
  }
  const faded = (n) => (n ? opacity(n) * faded(n.parentNode) : 1);
  let back = [0, 0, 0, 1];
  for (const [c, n] of layers) back = over([c[0], c[1], c[2], c[3] * faded(n)], back);
  const dim = faded(el);
  const fg = colour(el, inherited(el, 'color', '#000000'));
  let text = over([fg[0], fg[1], fg[2], fg[3] * dim], back);
  for (const veil of stretched(el, dialog)) {
    const c = background(veil);
    const film = [c[0], c[1], c[2], c[3] * opacity(veil)];
    text = over(film, text);
    back = over(film, back);
  }
  return ratio(text, back);
}

/* ---------- a small DOM ---------- */

const decode = (s) => String(s).replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>')
  .replace(/&lt;/g, '<').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const VOID = ['INPUT', 'BR', 'IMG', 'META', 'LINK', 'HR', 'SOURCE'];
const TOKEN = /<!--[\s\S]*?-->|<(\/)?([a-zA-Z][\w-]*)((?:\s+[^\s=>/"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/)?>|([^<]+)/g;
const kebab = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

function createDom() {
  const listeners = {};
  const errors = [];
  const run = (fn, self, event) => { fn.call(self, event)?.catch?.((err) => errors.push(err.message)); };
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = {};
      this.nodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; }, getPropertyValue(k) { return this[k] || ''; } };
      for (const [k, v] of Object.entries(attrs)) this.setAttribute(k, v);
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attrs[kebab(k)],
        set: (_, k, v) => { this.attrs[kebab(k)] = String(v); return true; },
        has: (_, k) => kebab(k) in this.attrs,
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
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    hasAttribute(n) { return this.getAttribute(n) !== null; }
    removeAttribute(n) { delete this.attrs[n]; }
    setAttribute(n, v) {
      this.attrs[n] = String(v);
      if (n === 'style') {
        for (const [prop, value] of declarations(String(v))) {
          this.style[prop] = value;
          this.style[prop.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = value;
        }
      }
    }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get childNodes() { return this.nodes; }
    get firstChild() { return this.nodes[0] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get parentElement() { return this.parentNode; }
    get isConnected() { return root(this) === doc.documentElement; }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    get type() { return this.attrs.type || ''; }
    set type(v) { this.attrs.type = String(v); }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get checked() { return this.on ?? 'checked' in this.attrs; }
    set checked(v) { this.on = Boolean(v); }
    get value() {
      if (this.tagName === 'SELECT') {
        const options = this.querySelectorAll('option');
        const picked = options.find((o) => o.attrs.value === this.typed) || options.find((o) => 'selected' in o.attrs) || options[0];
        return picked ? picked.attrs.value ?? picked.textContent : '';
      }
      return this.typed ?? this.attrs.value ?? '';
    }
    set value(v) { this.typed = String(v); }
    detach(node) { const p = node.parentNode; if (p) p.nodes = p.nodes.filter((n) => n !== node); }
    insertBefore(node, ref) {
      this.detach(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? { text: n } : n); }
    prepend(node) { this.insertBefore(node, this.nodes[0]); }
    removeChild(node) { this.detach(node); node.parentNode = null; return node; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceWith(node) { this.parentNode.insertBefore(node, this); this.remove(); }
    after(node) { this.parentNode.insertBefore(node, this.parentNode.nodes[this.parentNode.nodes.indexOf(this) + 1]); }
    before(node) { this.parentNode.insertBefore(node, this); }
    insertAdjacentElement(where, node) {
      if (where === 'beforebegin') this.before(node);
      else if (where === 'afterend') this.after(node);
      else if (where === 'afterbegin') this.prepend(node);
      else this.appendChild(node);
      return node;
    }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      this.append(...nodes);
    }
    get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : n.text ?? n.textContent ?? '')).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.append(s); }
    set innerHTML(html) {
      this.replaceChildren();
      const stack = [this];
      for (const m of String(html ?? '').matchAll(TOKEN)) {
        const [, close, tag, rest, selfClosed, text] = m;
        const top = stack[stack.length - 1];
        if (text !== undefined) { top.append(decode(text)); continue; }
        if (!tag) continue; // comment
        if (close) { if (stack.length > 1 && top.tagName === tag.toUpperCase()) stack.pop(); continue; }
        const attrs = {};
        for (const a of rest.matchAll(/([^\s=>/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
          attrs[a[1]] = decode(a[2] ?? a[3] ?? a[4] ?? '');
        }
        const el = top.appendChild(new El(tag, attrs));
        if (!selfClosed && !VOID.includes(el.tagName)) stack.push(el);
      }
    }
    get innerHTML() { return this.textContent; }
    matches(selector) { return splitTop(selector, ',').some((s) => matchesSelector(this, s)); }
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
    dispatchEvent(event) { fire(this, event); return !event.defaultPrevented; }
    click() { if (!this.disabled) fire(this, { type: 'click' }); }
    focus() { doc.activeElement = this; }
    blur() {}
    scrollIntoView() {}
    setPointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, x: 0, y: 0 }; }
    getContext() { return new Proxy({}, { get: () => () => ({ width: 0 }) }); }
  }

  // Bubbles from the target through its parents to the document and window listeners.
  function fire(target, init) {
    let stopped = false;
    const event = {
      target, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; }, ...init,
    };
    for (let c = target; c && !stopped; c = c.parentNode) {
      const local = { ...event, currentTarget: c, preventDefault: () => { event.defaultPrevented = true; }, stopPropagation: () => { stopped = true; } };
      for (const fn of (c.listeners[event.type] || []).slice()) run(fn, c, local);
    }
    if (!stopped) for (const fn of (listeners[event.type] || []).slice()) run(fn, doc, event);
  }

  const html = new El('html', { lang: 'en', 'data-theme': 'neon' });
  const body = html.appendChild(new El('body'));
  body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(HTML)[1].replace(/<script[\s\S]*?<\/script>/g, '');
  doc = {
    body,
    documentElement: html,
    activeElement: body,
    hidden: false,
    readyState: 'loading',
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    createTextNode: (text) => ({ text: String(text) }),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelectorAll: (s) => html.querySelectorAll(s),
    querySelector: (s) => html.querySelector(s),
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener: (type, fn) => { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
  };
  const emit = (type) => (listeners[type] || []).slice().forEach((fn) => fn({ type, target: doc }));
  return { doc, El, fire, emit, errors };
}

/* ---------- replies ---------- */

const answer = (value) => () => Promise.resolve(value);
const fails = (message) => () => Promise.reject(new Error(message));
const never = () => () => new Promise(() => {});

// The ways a read can go wrong. The texts in them are what must never reach the screen.
const BROKEN = {
  'rejects': fails('spawn /opt/rog/python ENOENT'),
  'returns nothing': answer(undefined),
  'returns ok:false': answer({ ok: false }),
  'returns an internal error': answer({ ok: false, err: 'PermissionError: /sys/class/firmware' }),
  'never answers': never(),
};

const series = (base) => Array.from({ length: 12 }, (_, i) => base + i);
const history = (extra = {}) => ({
  ok: true,
  bucket_s: 60,
  rows: 12,
  enabled: true,
  retention_days: 30,
  series: { cpu_temp_avg: series(50), gpu_temp_avg: series(45), cpu_usage_avg: series(10) },
  stats: { cpu_temp: { min: 50, avg: 55, max: 61 }, gpu_temp: { min: 45, avg: 50, max: 56 }, cpu_usage: { min: 10, avg: 15, max: 21 } },
  ...extra,
});

const control = (label, value) => ({ value, min: 15, max: 150, default: value, unit: 'W', writable: true, label_en: label });

const GOOD = {
  listDisplays: {
    ok: true,
    displays: [{ index: 0, name: 'eDP-1', width: 2560, height: 1600, primary: true }],
    active: 0,
    mode: { session: 'x11', xwayland: false, x11Active: true, compat: false },
    offsetRange: null,
    placement: { width: 2560, height: 1600, size: { width: 300, height: 200 }, base: { x: 16, y: 16 } },
  },
  getFpsLogging: { ok: true, enabled: false, mangohud: true },
  getGameMode: { ok: true, enabled: false, mangohud: true, missing: [] },
  getPowerControl: { ok: true, available: true, controls: { pl1: control('Sustained limit', 80), pl2: control('Burst limit', 120) } },
  getThermalGuardian: { ok: true, active: false, scriptExists: true, mode: 'protection', cpuCeiling: 92, gpuCeiling: 83 },
  getGamingCap: { ok: true, rpm: 6000, maxRpm: 7000 },
  getDeviceDocs: { ok: true, docs: [{ vendor: 'Intel', component_class: 'CPU-laptop', safe_range_rules: 'Check the maker’s page.', official_docs: [] }] },
  historyQuery: history(),
};

const STATS = { cpu: { model: 'Test CPU 9000', avg: 55, package: 61 }, gpu: { mode: 'Hybrid', active: {} }, fans: [], sys: {} };

/* ---------- the dialogs ---------- */

function installClock(win) {
  let now = Date.parse('2026-01-01T12:00:00Z');
  let id = 0;
  const timers = new Map();
  win.setTimeout = (fn, ms = 0, ...args) => { timers.set(++id, { at: now + ms, every: 0, fn: () => fn(...args) }); return id; };
  win.setInterval = (fn, ms = 1, ...args) => { timers.set(++id, { at: now + ms, every: Math.max(1, ms), fn: () => fn(...args) }); return id; };
  win.clearTimeout = (t) => { timers.delete(t); };
  win.clearInterval = win.clearTimeout;
  return (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [key, timer] of timers) if (timer.at <= end && (!next || timer.at < next[1].at)) next = [key, timer];
      if (!next) break;
      const [key, timer] = next;
      now = timer.at;
      if (timer.every) timer.at += timer.every;
      else timers.delete(key);
      timer.fn();
    }
    now = end;
  };
}

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
};

// replies: name -> a function that answers that read. Everything else resolves { ok: true }.
function boot(replies = {}) {
  const reads = {};
  const calls = {};
  const handlers = Object.fromEntries(Object.entries(GOOD).map(([name, value]) => [name, answer(value)]));
  Object.assign(handlers, replies);
  const rog = Object.fromEntries(Object.entries(handlers).map(([name, fn]) => [name, (...args) => {
    calls[name] = (calls[name] || 0) + 1;
    return fn(...args);
  }]));
  reads.setOverlay = [];
  rog.setOverlay = (cfg) => { reads.setOverlay.push({ ...cfg }); return Promise.resolve({ ok: true }); };
  const env = createEnv({ rog, rogDefault: { ok: true } });
  const win = env.window;
  const dom = createDom();
  const drawn = [];
  const advance = installClock(win);
  Object.assign(win, {
    document: dom.doc,
    addEventListener: dom.doc.addEventListener,
    removeEventListener: dom.doc.removeEventListener,
    fetch: () => Promise.reject(new Error('no network')),
    Option: function Option(label, value) { const o = new dom.El('option', { value }); o.textContent = label; return o; },
    console: { ...console, warn() {}, error() {}, log() {} },
    $: (id) => dom.doc.getElementById(id),
    toast() {},
    closeControlMenus() {},
    rogChoiceDialog: () => Promise.resolve({ choice: 'cancel' }),
    rogConfirm: () => Promise.resolve(false),
    lastStats: null,
    drawChart: (canvas, values) => drawn.push(values),
    wireChartHover() {},
    makeDraggable() {},
  });
  env.load(...SCRIPTS);
  dom.doc.readyState = 'complete';
  dom.emit('DOMContentLoaded');
  win.i18n.set('en');

  const el = (id) => dom.doc.getElementById(id);
  const all = (scope, selector = '*') => scope.querySelectorAll(selector).filter(shown);
  const text = (scope) => {
    const walk = (n) => (n instanceof dom.El ? (declared(n, 'display') === 'none' || n.hidden ? '' : n.nodes.map(walk).join(' ')) : n.text ?? '');
    return shown(scope) ? walk(scope).replace(/\s+/g, ' ').trim() : '';
  };
  const retry = (id) => all(el(id), 'button').find((b) => !b.disabled && b.textContent.trim() === 'Try again') || null;
  const open = async (id) => {
    if (id === 'overlay-modal') el('overlay-btn').click();
    if (id === 'power-modal') el('power-btn').click();
    if (id === 'diag-modal') win.openDiag();
    if (id === 'lt-history-modal') el('hist-longterm').click();
    await settle();
    return el(id);
  };
  const isOpen = (id) => Boolean(el(id)) && shown(el(id));
  return {
    errors: dom.errors, win, dom, env, calls, sent: reads.setOverlay, drawn, el, all, text, retry, open, isOpen,
    async wait(ms) { advance(ms); await settle(); },
    async press(node) { node.click(); await settle(); },
    async key(target, type, init) { dom.fire(target, { type, ...init }); await settle(); },
  };
}

// The dialog says a read failed, offers to try again and shows nothing internal.
function assertSaysUnread(app, id, what) {
  const seen = app.text(app.el(id));
  assert.match(seen, UNREAD, `${what}: the dialog says what could not be read`);
  assert.doesNotMatch(seen, INTERNAL, `${what}: nothing internal on screen`);
  assert.ok(app.retry(id), `${what}: there is a "Try again" button`);
}

function assertQuiet(app, id, what) {
  assert.doesNotMatch(app.text(app.el(id)), UNREAD, `${what}: no failure message`);
  assert.equal(app.retry(id), null, `${what}: no "Try again"`);
}

const monitors = (app) => app.el('overlay-display').querySelectorAll('option').length;
const sliders = (app, panel) => app.el(panel).querySelectorAll('input[type="range"]').length;

async function turnOverlayOn(app, what) {
  const box = app.el('overlay-enabled');
  assert.ok(shown(box) && !box.disabled, `${what}: the on/off switch can be used`);
  box.checked = true;
  await app.key(box, 'change');
  assert.equal(app.sent.at(-1)?.enabled, true, `${what}: one click turns the overlay on`);
}

/* ---------- tests ---------- */

// Guard: this already holds and proves the harness; it must keep holding.
test('with good answers each of the four dialogs opens and shows its data', async () => {
  const app = boot();
  for (const id of DIALOGS) {
    await app.open(id);
    assert.ok(app.isOpen(id), `${id} is open`);
  }
  assert.equal(monitors(app), 1);
  assert.equal(sliders(app, 'power-cpu-panel') > 0, true, 'CPU limits');
  assert.equal(sliders(app, 'power-guardian-panel') > 0, true, 'guardian ceilings');
  assert.ok(app.drawn.some((values) => values.length === 12), 'history charts');
  app.win.diagUpdateInfo(STATS);
  assert.match(app.text(app.el('diag-modal')), /Test CPU 9000/);
  await turnOverlayOn(app, 'good answers');
  for (const id of ['overlay-modal', 'power-modal', 'lt-history-modal']) assertQuiet(app, id, id);
});

test('overlay: a read that fails or never answers still opens the dialog, says so and keeps on/off', async () => {
  for (const name of ['listDisplays', 'getFpsLogging', 'getGameMode']) {
    for (const [how, reply] of Object.entries(BROKEN)) {
      const what = `${name} ${how}`;
      const app = boot({ [name]: reply });
      await app.open('overlay-modal');
      assert.ok(app.isOpen('overlay-modal'), `${what}: the dialog opens at once ${app.errors}`);
      if (how === 'never answers') await app.wait(10100);
      assertSaysUnread(app, 'overlay-modal', what);
      const said = app.all(app.el('overlay-modal'))
        .filter((n) => UNREAD.test(app.text(n)) && !n.children.some((c) => UNREAD.test(app.text(c))))
        .map((n) => app.text(n)).join(' ');
      assert.match(said, name === 'listDisplays' ? /monitor|display|screen/i : /fps|game|mangohud/i, `${what}: says what`);
      await turnOverlayOn(app, what);
    }
  }
});

test('overlay: Try again reads again, and a reply with no desktop mode does not break the dialog', async () => {
  let attempt = 0;
  const app = boot({ listDisplays: () => Promise.resolve((attempt += 1) === 1 ? undefined : GOOD.listDisplays) });
  await app.open('overlay-modal');
  assert.ok(app.retry('overlay-modal'), 'there is a "Try again" button');
  await app.press(app.retry('overlay-modal'));
  assert.equal(monitors(app), 1, 'the monitor is listed after trying again');
  assertQuiet(app, 'overlay-modal', 'after a good retry');

  const partial = boot({ listDisplays: answer({ ok: true, displays: GOOD.listDisplays.displays }) });
  await partial.open('overlay-modal');
  assert.ok(partial.isOpen('overlay-modal'), 'a partial reply opens the dialog');
  assert.equal(monitors(partial), 1, 'and lists the monitor');
  await turnOverlayOn(partial, 'partial reply');
});

test('power center: limits that cannot be read say why, and Try again brings them', async () => {
  for (const [how, reply] of Object.entries(BROKEN)) {
    let broken = true;
    const app = boot({ getPowerControl: (...a) => (broken ? reply(...a) : Promise.resolve(GOOD.getPowerControl)) });
    await app.open('power-modal');
    if (how === 'never answers') {
      assert.match(app.text(app.el('power-modal')), LOADING, 'while waiting it says it is loading');
      await app.wait(10100);
      assert.doesNotMatch(app.text(app.el('power-modal')), LOADING, 'after 10 s it no longer looks like loading');
    }
    assertSaysUnread(app, 'power-modal', how);
    broken = false;
    await app.press(app.retry('power-modal'));
    assert.ok(sliders(app, 'power-cpu-panel') > 0, `${how}: the limits are there after trying again`);
    assertQuiet(app, 'power-modal', `${how}, then a good retry`);
  }
});

test('power center: a guardian that cannot be read says so and can be tried again', async () => {
  for (const [how, reply] of Object.entries(BROKEN)) {
    let broken = true;
    const app = boot({ getThermalGuardian: (...a) => (broken ? reply(...a) : Promise.resolve(GOOD.getThermalGuardian)) });
    await app.open('power-modal');
    if (how === 'never answers') await app.wait(10100);
    assertSaysUnread(app, 'power-modal', how);
    broken = false;
    await app.press(app.retry('power-modal'));
    assert.ok(sliders(app, 'power-guardian-panel') > 0, `${how}: the ceilings are there after trying again`);
  }
});

test('advanced: documentation that cannot be read says why, and Try again really reads again', async () => {
  for (const [how, reply] of Object.entries(BROKEN)) {
    let broken = true;
    const app = boot({ getDeviceDocs: (...a) => (broken ? reply(...a) : Promise.resolve(GOOD.getDeviceDocs)) });
    await app.open('power-modal');
    await app.press(app.el('power-advanced-btn'));
    if (how === 'never answers') await app.wait(10100);
    assertSaysUnread(app, 'power-modal', how);
    broken = false;
    await app.press(app.retry('power-modal'));
    assert.match(app.text(app.el('power-advanced-panel')), /Intel/, `${how}: the makers are offered after trying again`);
  }
});

test('Escape closes each of the four dialogs', async () => {
  for (const id of DIALOGS) {
    const app = boot();
    await app.open(id);
    assert.ok(app.isOpen(id), `${id} is open`);
    await app.key(app.dom.doc.body, 'keydown', { key: 'Escape' });
    assert.equal(app.isOpen(id), false, `${id} closes with Escape`);
  }
});

test('power center: Escape that answers a question on top of it leaves it open', async () => {
  const app = boot();
  await app.open('power-modal');
  app.el('confirm-modal').classList.remove('hidden');
  await app.key(app.dom.doc.body, 'keydown', { key: 'Escape' });
  assert.ok(app.isOpen('power-modal'), 'still open behind the question');
  app.el('confirm-modal').classList.add('hidden');
  await app.key(app.dom.doc.body, 'keydown', { key: 'Escape' });
  assert.equal(app.isOpen('power-modal'), false, 'the next Escape closes it');
});

test('long-term history: loading, then an error or no answer offers Try again, then the data', async () => {
  for (const [how, reply] of Object.entries(BROKEN)) {
    let broken = true;
    const app = boot({ historyQuery: (...a) => (broken ? reply(...a) : Promise.resolve(history())) });
    await app.open('lt-history-modal');
    if (how === 'never answers') {
      assert.match(app.text(app.el('lt-history-modal')), LOADING, 'while waiting it says it is reading');
      await app.wait(10100);
      assert.doesNotMatch(app.text(app.el('lt-history-modal')), LOADING, 'after 10 s it no longer looks like loading');
    }
    assertSaysUnread(app, 'lt-history-modal', how);
    broken = false;
    await app.press(app.retry('lt-history-modal'));
    assert.ok(app.drawn.some((values) => values.length === 12), `${how}: the charts are drawn after trying again`);
    assertQuiet(app, 'lt-history-modal', `${how}, then a good retry`);
  }
});

test('long-term history: with no data yet it says when there will be, and never promises it while turned off', async () => {
  const empty = boot({ historyQuery: answer(history({ rows: 0, series: {}, stats: {} })) });
  await empty.open('lt-history-modal');
  assert.match(empty.text(empty.el('lt-status')), /minute/i, 'says when the first data arrives');
  assertQuiet(empty, 'lt-history-modal', 'empty history');

  const off = boot({ historyQuery: answer(history({ rows: 0, series: {}, stats: {}, enabled: false })) });
  await off.open('lt-history-modal');
  assert.match(off.text(off.el('lt-status')), /turned off|is off|disabled/i, 'says that nothing is being saved');
});

test('diagnostics: with no readings yet the information section says so instead of staying blank', async () => {
  const app = boot();
  await app.open('diag-modal');
  assert.notEqual(app.text(app.el('diag-info-grid')), '', 'it says it is waiting for the readings');
  app.win.diagUpdateInfo(STATS);
  assert.match(app.text(app.el('diag-info-grid')), /Test CPU 9000/);
});

test('diagnostics: the keyboard test keys can be seen in the three themes, at 12 px or more', async () => {
  const bad = [];
  for (const theme of THEMES) {
    const app = boot();
    app.dom.doc.documentElement.setAttribute('data-theme', theme);
    const dialog = await app.open('diag-modal');
    const keys = app.all(dialog, '[data-kcode]');
    assert.ok(keys.length > 60, 'the keyboard is drawn');
    const look = (key, state) => {
      const size = fontSize(key);
      const k = contrastOf(key, dialog);
      if (size < 12) bad.push(`${theme} ${state} key: ${size.toFixed(1)} px`);
      if (k < 4.5) bad.push(`${theme} ${state} key: contrast ${k.toFixed(2)}`);
    };
    look(keys[0], 'idle');
    for (const layer of stretched(keys[0], dialog)) {
      if (layer.textContent.trim()) bad.push(`${theme}: "${layer.textContent.trim()}" is printed over the keys`);
    }
    await app.press(app.el('diag-kb-activate'));
    await app.key(app.dom.doc.body, 'keydown', { key: 'a', code: 'KeyA' });
    look(keys.find((k) => k.getAttribute('data-kcode') === 'KeyA'), 'pressed');
  }
  assert.deepEqual(bad, []);
});

test('no text in the four dialogs is under 12 px, in capitals or letter-spaced', async () => {
  const app = boot();
  const bad = new Set();
  const ACRONYMS = /\b(CPU|GPU|RPM|FPS|BIOS|XL|RAM|VRAM|DISK|BAT|FAN|AMD|NVIDIA|ASUS|MSI|SKU|HDR|USB|AC|OK|PL[12])\b/g;
  const look = (id) => {
    const dialog = app.el(id);
    for (const node of app.all(dialog)) {
      // the title and close button belong to the shared dialog look; the preview copies the game overlay
      if (node.tagName === 'H3' || node.closest('.modal-close') || node.closest('select') || node.closest('#ov-preview-card')) continue;
      const own = node.nodes.filter((n) => !(n instanceof app.dom.El)).map((n) => n.text ?? '').join('').trim();
      if (!/\p{L}/u.test(own)) continue;
      const name = `${id} "${own.slice(0, 30)}"`;
      const size = fontSize(node);
      if (size < 11.95) bad.add(`${name}: ${size.toFixed(1)} px`);
      if (node.closest('[data-kcode]')) continue; // key caps print what the real keyboard prints
      const letters = own.replace(ACRONYMS, '').replace(/[^\p{L}]/gu, '');
      const caps = letters.length >= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
      if (caps || inherited(node, 'text-transform', 'none') === 'uppercase') bad.add(`${name}: capitals`);
      if (!/^(normal|0[a-z]*)$/.test(inherited(node, 'letter-spacing', 'normal'))) bad.add(`${name}: letter-spacing`);
    }
  };
  await app.open('overlay-modal');
  look('overlay-modal');
  await app.open('power-modal');
  for (const tab of app.all(app.el('power-tabs'), 'button')) {
    await app.press(tab);
    look('power-modal');
  }
  await app.press(app.el('power-advanced-btn'));
  look('power-modal');
  app.win.lastStats = STATS;
  await app.open('diag-modal');
  look('diag-modal');
  await app.open('lt-history-modal');
  look('lt-history-modal');
  assert.deepEqual([...bad], []);
});

test('the choices are segmented controls and the main actions are the new buttons', async () => {
  const app = boot();
  for (const id of DIALOGS) await app.open(id);
  const choices = [
    ...app.el('overlay-modal').querySelectorAll('[data-scale], [data-skin]'),
    ...app.el('power-tabs').querySelectorAll('button'),
    ...app.el('lt-history-modal').querySelectorAll('[data-range]'),
  ];
  assert.ok(choices.length >= 10, 'sizes, skins, tabs and ranges are there');
  for (const b of choices) {
    assert.ok(b.classes().includes('v25-seg') && b.closest('.v25-segs'), `"${b.textContent}" is a segment of a choice`);
  }
  const groups = { 'ov-scale': 'overlay-modal', 'ov-skin': 'overlay-modal', 'power-tabs': 'power-modal', 'lt-range': 'lt-history-modal' };
  for (const [group, dialog] of Object.entries(groups)) {
    await app.open(dialog);
    const segments = () => app.el(group).querySelectorAll('button');
    const marked = () => segments().filter((b) => b.classes().includes('on'));
    assert.equal(marked().length, 1, `#${group}: one segment looks chosen`);
    await app.press(segments().at(-1));
    assert.deepEqual(marked(), [segments().at(-1)], `#${group}: the mark follows the choice`);
  }
  const has = (id, ...classes) => classes.every((c) => app.el(id).classes().includes(c));
  assert.ok(has('power-apply', 'v25-btn', 'sug'), 'Apply is the main action');
  assert.ok(has('power-reset', 'v25-btn', 'dang'), 'Factory reset is a destructive action');
});

/* ---------- the demo data ---------- */

function demoStub() {
  const script = path.join(__dirname, '..', '..', 'scripts', 'visual-regression.py');
  const code = 'import json,runpy,sys; m=runpy.run_path(sys.argv[1], run_name="visual"); '
    + 'sys.stdout.write(json.dumps(m["PRELOAD_STUB_JS"]))';
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', code, script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('with the demo data the four dialogs are captured loaded, with no failure message', async () => {
  const window = { addEventListener() {} };
  vm.runInNewContext(demoStub(), { window, localStorage: { setItem() {} }, console: {} });
  const app = boot(Object.fromEntries(Object.keys(GOOD).map((name) => [name, (...a) => window.rog[name](...a)])));
  await app.open('overlay-modal');
  assert.ok(app.isOpen('overlay-modal'), 'overlay opens');
  assert.ok(monitors(app) > 0, 'a monitor is listed');
  assert.ok(shown(app.el('ov-place-map')), 'the placement map is drawn');
  assertQuiet(app, 'overlay-modal', 'demo overlay');
  await app.open('power-modal');
  assert.ok(sliders(app, 'power-cpu-panel') > 0, 'CPU limits');
  assert.ok(sliders(app, 'power-gpu-panel') > 0, 'GPU limits');
  assert.ok(sliders(app, 'power-guardian-panel') > 0, 'guardian ceilings, on the tab that opens first');
  assertQuiet(app, 'power-modal', 'demo power center');
  await app.press(app.el('power-advanced-btn'));
  assert.ok(app.el('power-advanced-panel').querySelectorAll('option').length > 2, 'makers to choose from');
  await app.open('lt-history-modal');
  assert.ok(app.drawn.some((values) => values.filter(Number.isFinite).length > 10), 'charts with data');
  assertQuiet(app, 'lt-history-modal', 'demo history');
});

// Guard: the shared card, title and close button are styled in one place only.
test('the dialog sheet is scoped to dialogs and leaves the shared card alone', () => {
  const selectors = parseSheet(SHEET).flatMap((rule) => rule.selectors);
  const scope = /^(\.modal|#overlay-modal|#power-modal|#diag-modal|#diag-display-overlay|#lt-history-modal)(?![\w-])/;
  assert.deepEqual(selectors.filter((s) => !scope.test(s)), [], 'every selector starts with .modal or a dialog id');
  const shared = selectors.filter((s) => /\.modal(-card|-close)?(?![\w-])[^\s>+~]*$/.test(s));
  assert.deepEqual(shared, [], '.modal, .modal-card and .modal-close are not restyled here');
});
