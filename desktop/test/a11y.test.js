'use strict';
// Pase de accesibilidad (roadmap P3) del renderer:
//  (1) estático sobre index.html y las plantillas de los módulos: cada <button> tiene nombre
//      accesible, cada campo tiene etiqueta y cada modal es role="dialog" + aria-modal +
//      aria-labelledby a un título que existe;
//  (2) el estado activo de segmentos y modos no va solo en el color (aria-pressed);
//  (3) renderer/modal-focus.js (foco al abrir, trampa de Tab, devolver el foco) con un DOM falso.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const R = path.join(__dirname, '..', 'renderer');
const read = (f) => fs.readFileSync(path.join(R, f), 'utf8');
const HTML = read('index.html');
const JS_FILES = fs.readdirSync(R).filter((f) => f.endsWith('.js'));
const lineOf = (src, idx) => src.slice(0, idx).split('\n').length;
const stripComments = (s) => s.replace(/<!--[^]*?-->/g, '');

// Botones sin texto que el JS rellena antes de mostrarlos: id -> archivo que pone su texto.
const FILLED_BY_JS = {
  'overlay-notice-action': ['overlay-editor.js', /\$\('overlay-notice-action'\)\.textContent = v\.actionLabel/],
  'gpu-info-query': ['gpu-info.js', /querySelector\('#gpu-info-query'\);\s*button\.textContent = text\('query'/],
  'gpu-info-close': ['gpu-info.js', /querySelector\('#gpu-info-close'\)\.textContent = text\('close'/],
  // los [data-rec] del panel de grabación toman su texto de txt[...] en cada refresco
  'gs-stop': ['game-session.js', /querySelectorAll\('\[data-rec\]'\)\.forEach\(\(el\) => \{\s*const v = txt\[el\.dataset\.rec\]/],
  // "mostrar 10 más": RogPagedList.syncButton (paged-list.js) pone texto y title en cada render
  'events-more': ['event-detail.js', /_paged\.syncButton\(moreBtn,/],
  'allprocs-more': ['app.js', /paged\.syncButton\(moreBtn,/],
  'procs-more': ['app.js', /procsPaged\.syncButton\(\$\('procs-more'\),/],
  'drivers-more': ['drivers-info.js', /more\.textContent = text\('drivers\.more'/],
  'drivers-refresh': ['drivers-info.js', /querySelector\('#drivers-refresh'\)\.textContent = text\('drivers\.refresh'/],
  'drivers-close': ['drivers-info.js', /querySelector\('#drivers-close'\)\.textContent = text\('drivers\.close'/],
  'lt-export': ['history-longterm.js', /\$m\('#lt-export'\)\.textContent = t\('lt\.export'\)/],
  'lt-close': ['history-longterm.js', /\$m\('#lt-close'\)\.textContent = t\('common\.close'\)/],
  // los segmentos de rango no llevan id: se reconocen por su clase
  'hist-seg-btn': ['history-longterm.js', /querySelectorAll\('\[data-range\]'\)\.forEach\(\(b\) => \{\s*b\.textContent = t\('lt\.range_'/],
  'sysinfo-close': ['sysinfo-view.js', /querySelector\('#sysinfo-close'\)\.textContent = text\('prov\.close'/],
};

function buttons(src) {
  const out = [];
  const re = /<button\b([^>]*)>([^]*?)<\/button>/g;
  let m;
  while ((m = re.exec(src))) out.push({ attrs: m[1], inner: m[2], line: lineOf(src, m.index) });
  return out;
}
const hasName = (attrs) => /\b(aria-label|aria-labelledby|title)=/.test(attrs) || /data-i18n=/.test(attrs);
const innerText = (inner) => inner.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
const idOf = (attrs) => (/\bid="([^"]+)"/.exec(attrs) || [])[1];
// clave en FILLED_BY_JS: el id o, si no hay, la primera clase
const keyOf = (attrs) => idOf(attrs) || (/\bclass="([^" ]+)/.exec(attrs) || [])[1];

test('index.html: cada <button> tiene texto, aria-label, title o data-i18n', () => {
  const bad = buttons(stripComments(HTML)).filter((b) => !innerText(b.inner) && !hasName(b.attrs) && !FILLED_BY_JS[keyOf(b.attrs)]);
  assert.deepEqual(bad.map((b) => `L${b.line}: <button${b.attrs}>`), []);
});

test('plantillas JS del renderer: cada <button> tiene nombre (o su texto lo pone el JS, comprobado)', () => {
  const bad = [];
  for (const f of JS_FILES) {
    const src = read(f);
    for (const b of buttons(src)) {
      if (innerText(b.inner) || hasName(b.attrs)) continue; // ${...} cuenta como texto
      if (FILLED_BY_JS[keyOf(b.attrs)]) continue;
      bad.push(`${f}:${b.line} <button${b.attrs.slice(0, 80)}>`);
    }
  }
  assert.deepEqual(bad, []);
});

test('los botones que se rellenan desde JS de verdad reciben su texto', () => {
  assert.match(read('paged-list.js'), /btn\.textContent = st\.label/, 'syncButton pone el texto');
  for (const [id, [file, re]] of Object.entries(FILLED_BY_JS)) {
    const src = read(file);
    assert.ok(src.includes(id), `${file} no menciona #${id}`);
    assert.match(src, re, `${file}: no encuentro dónde se pone el texto de #${id}`);
  }
});

test('index.html: cada input/select/textarea visible tiene etiqueta (label, aria-label o aria-labelledby)', () => {
  const src = stripComments(HTML);
  const bad = [];
  const re = /<(input|select|textarea)\b([^>]*)>/g;
  let m;
  while ((m = re.exec(src))) {
    const a = m[2];
    if (/type="hidden"/.test(a) || /aria-hidden="true"/.test(a)) continue;
    if (/\b(aria-label|aria-labelledby)=/.test(a)) continue;
    const id = idOf(a);
    if (id && new RegExp(`<label\\b[^>]*\\bfor="${id}"`).test(src)) continue;
    const before = src.slice(0, m.index);
    if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue; // envuelto en <label>
    bad.push(`L${lineOf(src, m.index)}: <${m[1]}${a.slice(0, 90)}>`);
  }
  assert.deepEqual(bad, []);
});

test('los <select> ocultos (fuente de verdad del JS) están fuera del árbol accesible y del Tab', () => {
  for (const id of ['aura-effect', 'aura-profile-select']) {
    const tag = new RegExp(`<select id="${id}"[^>]*>`).exec(HTML)[0];
    assert.match(tag, /class="hidden"/);
    assert.match(tag, /aria-hidden="true"/);
    assert.match(tag, /tabindex="-1"/);
  }
});

test('index.html: cada modal es role="dialog" + aria-modal + aria-labelledby a un id que existe', () => {
  const src = stripComments(HTML);
  const bad = [];
  const re = /<div\b([^>]*\bclass="modal(?:\s[^"]*)?"[^>]*|[^>]*\baria-modal="true"[^>]*)>/g;
  let m;
  while ((m = re.exec(src))) {
    const a = m[1];
    const lab = (/aria-labelledby="([^"]+)"/.exec(a) || [])[1];
    if (!/role="dialog"/.test(a) || !/aria-modal="true"/.test(a) || !lab || !src.includes(`id="${lab}"`)) {
      bad.push(`L${lineOf(src, m.index)}: ${a.trim().slice(0, 90)}`);
    }
  }
  assert.ok(src.match(/role="dialog"/g).length >= 15, 'el recorrido encontró los modales');
  assert.deepEqual(bad, []);
});

test('modales creados desde JS: role="dialog", aria-modal y aria-labelledby a su título', () => {
  const bad = [];
  let seen = 0;
  for (const f of JS_FILES) {
    const src = read(f);
    // a) createElement + className = 'modal hidden'
    const reEl = /(\w+)\.className\s*=\s*'modal hidden';/g;
    let m;
    while ((m = reEl.exec(src))) {
      seen += 1;
      const v = m[1];
      const near = src.slice(m.index, m.index + 900);
      const lab = (new RegExp(`${v}\\.setAttribute\\('aria-labelledby',\\s*'([^']+)'\\)`).exec(near) || [])[1];
      const ok = near.includes(`${v}.setAttribute('role', 'dialog')`) && near.includes(`${v}.setAttribute('aria-modal', 'true')`)
        && lab && src.includes(`id="${lab}"`);
      if (!ok) bad.push(`${f}:${lineOf(src, m.index)} (${v})`);
    }
    // b) plantilla con class="modal hidden"
    const reTpl = /<div\b([^>]*\bclass="modal hidden"[^>]*)>/g;
    while ((m = reTpl.exec(src))) {
      seen += 1;
      const a = m[1];
      const lab = (/aria-labelledby="([^"]+)"/.exec(a) || [])[1];
      if (!/role="dialog"/.test(a) || !/aria-modal="true"/.test(a) || !lab || !src.includes(`id="${lab}"`)) bad.push(`${f}:${lineOf(src, m.index)}`);
    }
  }
  assert.ok(seen >= 10, `solo ${seen} modales JS encontrados`);
  assert.deepEqual(bad, []);
});

test('el estado activo no va solo en el color: aria-pressed en perfiles, GPU, tema, idioma y modos Aura', () => {
  const app = read('app.js');
  assert.match(app, /function setSegActive\(btn, on\)[^]*?setAttribute\('aria-pressed'/);
  for (const sel of ['#profile-seg button', '#gpu-seg button', '#mode-seg button', '.theme-card', '.lang-option']) {
    const uses = app.split(sel).length - 1;
    assert.ok(uses >= 1, `${sel} no aparece`);
  }
  assert.doesNotMatch(app, /#profile-seg button'\)\.forEach\(\(b\) =>\s*b\.classList\.toggle\('active'/);
  assert.doesNotMatch(app, /#gpu-seg button'\)\.forEach\(\(b\) => \{\s*b\.classList\.toggle\('active'/);
  assert.match(app, /class="mode-tile \$\{stateClass\}"[^`]*aria-pressed="\$\{isActive\}"/);
  assert.match(app, /class="lang-option[^`]*aria-pressed="\$\{l\.code === active\}"/);
  // menús desplegables: aria-expanded inicial y al abrir/cerrar
  assert.equal((HTML.match(/aria-expanded="false" data-menu-toggle=/g) || []).length, 3);
  assert.match(app, /btn\.setAttribute\('aria-expanded', String\(open\)\)/);
});

test('setSegActive solo escribe aria-pressed cuando cambia (update() corre cada segundo)', () => {
  const src = read('app.js');
  const body = /function setSegActive\(btn, on\) \{[^]*?\n\}/.exec(src)[0];
  const setSegActive = new Function(`${body}; return setSegActive;`)();
  const writes = [];
  const attrs = {};
  const btn = {
    classList: { toggle(c, on) { attrs[`class.${c}`] = on; } },
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    setAttribute: (n, v) => { writes.push(v); attrs[n] = v; },
  };
  setSegActive(btn, true);
  setSegActive(btn, true);
  setSegActive(btn, false);
  assert.deepEqual(writes, ['true', 'false']);
  assert.equal(attrs['class.active'], false);
});

test('nombres accesibles traducidos: barra (colapsar), rejilla Aura y filtros usan claves i18n que existen', () => {
  const i18n = read('i18n.js');
  for (const key of ['topbar.nav_toggle', 'aura.modes_group', 'aura.profile_name', 'procs.all_filter']) {
    const line = i18n.split('\n').find((l) => l.includes(`'${key}':`));
    assert.ok(line, key);
    for (const l of ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) assert.match(line, new RegExp(`\\b${l}: ['"]`), `${key}.${l}`);
  }
  assert.match(HTML, /id="nav-collapse-btn"[^>]*data-i18n-attr="title:topbar\.nav_toggle,aria-label:topbar\.nav_toggle"/);
  assert.doesNotMatch(HTML, /Toggle nav/);
  assert.match(HTML, /id="aura-mode-grid"[^>]*role="group"[^>]*aria-label:aura\.modes_group/);
  assert.match(HTML, /<script src="modal-focus\.js"><\/script>/);
});

// ---------------------------------------------------------------- modal-focus.js (DOM falso)
const MF = require('../renderer/modal-focus.js');

function makeDom() {
  const observers = [];
  const listeners = {};
  const doc = { listeners };
  class El {
    constructor(tag, attrs = {}, kids = []) {
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.children = [];
      this.parentNode = null;
      this.nodeType = 1;
      this.hidden = false;
      this.disabled = 'disabled' in attrs;
      this.type = attrs.type;
      const self = this;
      this.classList = {
        contains: (c) => self.cls().includes(c),
        add: (c) => { if (!self.cls().includes(c)) self.setAttribute('class', [...self.cls(), c].join(' ')); },
        remove: (c) => self.setAttribute('class', self.cls().filter((x) => x !== c).join(' ')),
      };
      kids.forEach((k) => this.append(k));
    }
    cls() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
    setAttribute(n, v) {
      this.attrs[n] = String(v);
      for (const o of observers) if (o.target === this && o.opts.attributes) o.cb([{ type: 'attributes', attributeName: n }]);
    }
    append(k) {
      k.parentNode = this;
      this.children.push(k);
      for (const o of observers) if (o.target === this && o.opts.childList) o.cb([{ type: 'childList', addedNodes: [k] }]);
      return k;
    }
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    closest(cls) { for (let x = this; x && x.cls; x = x.parentNode) if (x.cls().includes(cls.replace(/^\./, ''))) return x; return null; }
    all() { return this.children.flatMap((c) => [c, ...c.all()]); }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((s) => {
        const m = /^([a-z]*)((?:\[[^\]]+\])*)$/.exec(s);
        if (!m) return false;
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        for (const a of m[2].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
          const v = this.getAttribute(a[1]);
          if (v === null || (a[2] !== undefined && v !== a[2])) return false;
        }
        return true;
      });
    }
    querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    focus() {
      if (this.unfocusable) return; // como un elemento oculto: focus() no hace nada
      doc.activeElement = this;
      for (const fn of listeners.focusin || []) fn({ target: this });
    }
  }
  doc.body = new El('body');
  doc.activeElement = doc.body;
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  doc.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  const timers = [];
  const win = {
    MutationObserver: class { constructor(cb) { this.cb = cb; } observe(target, opts) { observers.push({ target, opts, cb: this.cb }); } },
    setTimeout: (fn) => timers.push(fn),
  };
  const flush = () => { while (timers.length) timers.shift()(); };
  const key = (k, shift = false) => {
    const e = { key: k, shiftKey: shift, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of listeners.keydown || []) fn(e);
    return e;
  };
  const el = (...a) => new El(...a);
  return { doc, win, el, flush, key };
}

function dialogDom() {
  const d = makeDom();
  const opener = d.doc.body.append(d.el('button', { id: 'opener' }));
  const a = d.el('button', { id: 'a' });
  const hiddenWrap = d.el('div', { class: 'hidden' }, [d.el('button', { id: 'h' })]);
  const input = d.el('input', { id: 'in', type: 'text' });
  const skip = d.el('button', { id: 'skip', tabindex: '-1' });
  const dis = d.el('button', { id: 'dis', disabled: '' });
  const z = d.el('button', { id: 'z' });
  const modal = d.doc.body.append(d.el('div', { id: 'm', class: 'modal hidden', role: 'dialog', 'aria-modal': 'true' },
    [d.el('h3', { id: 't' }), a, hiddenWrap, input, skip, dis, d.el('input', { type: 'hidden' }), z]));
  return { ...d, opener, modal, a, input, z };
}

test('isOpen / focusables: ocultos, deshabilitados, tabindex -1, input hidden y sin cajas fuera', () => {
  const { modal, a, input, z } = dialogDom();
  assert.equal(MF.isOpen(modal), false);
  modal.classList.remove('hidden');
  assert.equal(MF.isOpen(modal), true);
  modal.hidden = true;
  assert.equal(MF.isOpen(modal), false);
  assert.equal(MF.isOpen(null), false);
  assert.deepEqual(MF.focusables(modal), [a, input, z]);
  z.getClientRects = () => [];
  input.attrs['aria-hidden'] = 'true';
  assert.deepEqual(MF.focusables(modal), [a]);
});

test('nextFocus: da la vuelta en los bordes y deja al navegador en el medio', () => {
  const [x, y, w] = ['x', 'y', 'w'];
  assert.equal(MF.nextFocus([], x, false), null);
  assert.equal(MF.nextFocus([x, y, w], w, false), x);
  assert.equal(MF.nextFocus([x, y, w], x, true), w);
  assert.equal(MF.nextFocus([x, y, w], x, false), null);
  assert.equal(MF.nextFocus([x, y, w], y, true), null);
  assert.equal(MF.nextFocus([x, y, w], 'fuera', false), x);
  assert.equal(MF.nextFocus([x, y, w], 'fuera', true), w);
});

test('topmost: el último abierto según el historial, si no el último del DOM', () => {
  assert.equal(MF.topmost(['a', 'b'], ['b', 'a']), 'a');
  assert.equal(MF.topmost(['a', 'b'], ['c']), 'b');
  assert.equal(MF.topmost([], ['c']), null);
});

test('install: al abrir enfoca el diálogo, Tab da la vuelta y al cerrar devuelve el foco', () => {
  const { doc, win, flush, key, opener, modal, a, z } = dialogDom();
  MF.install(doc, win);
  opener.focus();
  modal.classList.remove('hidden');
  flush();
  assert.equal(doc.activeElement, modal, 'el diálogo recibe el foco');
  assert.equal(modal.getAttribute('tabindex'), '-1');
  assert.equal(key('Tab').defaultPrevented, true);
  assert.equal(doc.activeElement, a);
  z.focus();
  key('Tab');
  assert.equal(doc.activeElement, a, 'Tab en el último vuelve al primero');
  key('Tab', true);
  assert.equal(doc.activeElement, z, 'Mayús+Tab en el primero va al último');
  assert.equal(key('Enter').defaultPrevented, false, 'otras teclas no se tocan');
  const pre = { key: 'Tab', defaultPrevented: true, preventDefault() {} };
  for (const fn of doc.listeners.keydown) fn(pre);
  assert.equal(doc.activeElement, z, 'un Tab ya consumido no se toca');
  opener.focus();
  assert.equal(doc.activeElement, modal, 'el foco fuera de los diálogos abiertos vuelve al de arriba');
  a.focus();
  modal.classList.add('hidden');
  assert.equal(doc.activeElement, opener, 'al cerrar vuelve a donde estaba');
  assert.equal(key('Tab').defaultPrevented, false, 'sin modales abiertos, Tab normal');
});

test('install: respeta el foco que pone el propio modal y no roba el foco al cerrar si ya se movió', () => {
  const { doc, win, flush, opener, modal, input, el } = dialogDom();
  MF.install(doc, win);
  opener.focus();
  modal.classList.remove('hidden');
  input.focus(); // el código del modal enfoca su campo antes del setTimeout
  flush();
  assert.equal(doc.activeElement, input);
  const other = doc.body.append(el('button', { id: 'other' }));
  modal.classList.add('hidden');
  other.focus();
  assert.equal(doc.activeElement, other);
});

test('install: modales creados después (JS), apilados y vacíos', () => {
  const { doc, win, flush, key, el, opener, modal } = dialogDom();
  const api = MF.install(doc, win);
  opener.focus();
  modal.classList.remove('hidden');
  flush();
  // un segundo diálogo (confirmación) creado y abierto encima del primero
  const ok = el('button', { id: 'ok' });
  const wrap = el('div', {}, [el('div', { id: 'c', role: 'dialog', 'aria-modal': 'true' }, [ok])]);
  doc.body.append(wrap);
  const confirm = wrap.children[0];
  flush();
  assert.deepEqual(api.stack.map((d) => d.attrs.id), ['m', 'c']);
  assert.equal(doc.activeElement, confirm);
  key('Tab');
  assert.equal(doc.activeElement, ok, 'la trampa sigue al diálogo de arriba');
  confirm.setAttribute('class', 'hidden');
  assert.equal(doc.activeElement, modal, 'al cerrar la confirmación vuelve al primer diálogo');
  // diálogo sin nada enfocable: Tab se queda en el diálogo
  const empty = doc.body.append(el('div', { role: 'dialog', 'aria-modal': 'true', class: 'hidden' }));
  api.scan();
  empty.classList.remove('hidden');
  flush();
  opener.focus();
  assert.equal(key('Tab').defaultPrevented, true);
  assert.equal(doc.activeElement, empty);
  // nodos de texto añadidos al body no rompen el observador
  doc.body.append({ nodeType: 3, parentNode: null, children: [], all: () => [], matches: () => false, getAttribute: () => null });
});

test('install: si el botón que abrió el modal quedó oculto (menú cerrado), el foco va al botón del menú', () => {
  const { doc, win, flush, el, modal, a } = dialogDom();
  const toggle = el('button', { 'data-menu-toggle': 'help' });
  const item = el('button', { id: 'roadmap-btn' });
  doc.body.append(el('div', { class: 'control-menu' }, [toggle, el('div', { 'data-menu-panel': 'help' }, [item])]));
  MF.install(doc, win);
  item.focus();
  modal.classList.remove('hidden');
  flush();
  item.unfocusable = true; // el menú se cerró al hacer clic
  a.focus();
  modal.classList.add('hidden');
  assert.equal(doc.activeElement, toggle);
  // sin menú alrededor, no hay a dónde ir: el foco se queda donde el navegador lo deje
  const lone = doc.body.append(el('button', { id: 'lone' }));
  lone.focus();
  modal.classList.remove('hidden');
  flush();
  lone.unfocusable = true;
  a.focus();
  modal.classList.add('hidden');
  assert.equal(doc.activeElement, a);
});
