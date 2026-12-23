'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const renderer = path.join(__dirname, '..', 'renderer');
const source = fs.readFileSync(path.join(renderer, 'event-detail.js'), 'utf8');
const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const EVENTS = [['10:00:00', 'warn', 'CPU caliente', 'thermal']];

function fixture(staticShell = true, paged = false) {
  const ids = new Map();
  const changes = [];
  const translations = {};
  let lang = 'es';
  const doc = { activeElement: null, getElementById: (id) => ids.get(id) || null,
    querySelectorAll: () => [], querySelector: () => null };
  function element() {
    const listeners = {};
    const attrs = {};
    const classes = new Set();
    const el = { dataset: {}, children: [], isConnected: true, textContent: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: (k) => attrs[k] ?? null,
      addEventListener: (k, fn) => { (listeners[k] ||= []).push(fn); },
      dispatch(k, extra = {}) {
        const event = { target: el, preventDefault() { this.defaultPrevented = true; }, ...extra };
        for (const fn of listeners[k] || []) fn(event);
        return event;
      },
      focus() { doc.activeElement = el; },
      appendChild(child) { el.children.push(child); },
      querySelector: (s) => s[0] === '#' ? ids.get(s.slice(1)) : null,
      querySelectorAll: () => el.children,
    };
    Object.defineProperty(el, 'id', { set(id) { ids.set(id, el); }, get() { return [...ids].find(([, n]) => n === el)?.[0]; } });
    Object.defineProperty(el, 'className', { set(value) { classes.clear(); value.split(/\s+/).forEach((c) => classes.add(c)); } });
    Object.defineProperty(el, 'innerHTML', { set(value) {
      el.children.forEach((n) => { n.isConnected = false; }); el.children = [];
      for (const match of value.matchAll(/<(\w+)\b([^>]*)>/g)) {
        const [, , attributes] = match;
        if (!/id="|class="[^"]*event-item/.test(attributes)) continue;
        const child = element();
        for (const attr of attributes.matchAll(/([\w-]+)="([^"]*)"/g)) {
          const [, k, v] = attr;
          if (k === 'id') child.id = v;
          else if (k === 'class') child.className = v;
          else if (k === 'data-key') child.dataset.key = v;
          else child.setAttribute(k, v);
        }
        el.children.push(child);
      }
    } });
    return el;
  }
  doc.body = element(); doc.createElement = element; doc.activeElement = doc.body;
  const ul = element(); ul.id = 'events';
  element().id = 'event-filter-bar';
  if (staticShell) {
    const shell = html.match(/<div id="event-detail-modal"[\s\S]*?<\/button>\s*<\/div>\s*<\/div>/);
    assert.ok(shell, 'el fixture debe cargar el shell real de index.html');
    doc.body.innerHTML = shell[0];
  }
  const win = element();
  if (paged) {
    const more = element(); more.id = 'events-more';
    const ctx = { window: win, module: undefined };
    vm.runInNewContext(fs.readFileSync(path.join(renderer, 'paged-list.js'), 'utf8'), ctx);
  }
  win.i18n = { register: (map) => Object.assign(translations, map), onChange: (fn) => changes.push(fn) };
  translations['list.more'] = { es: 'Mostrar {n} más', en: 'Show {n} more' };
  win.t = (key, vars) => (translations[key]?.[lang] || key)
    .replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m));
  vm.runInNewContext(source, { window: win, document: doc, localStorage: { getItem: () => null, setItem() {} } },
    { filename: path.join(renderer, 'event-detail.js') });
  win.RogEventDetail.init(); win.RogEventDetail.renderList(EVENTS);
  return { win, doc, ul, more: doc.getElementById('events-more'), render: (events = EVENTS) => win.RogEventDetail.renderList(events),
    open() { const row = ul.children[0]; row.focus(); row.dispatch('click'); return row; },
    get: (id) => doc.getElementById('event-detail-' + id),
    setLang(value) { lang = value; changes.forEach((fn) => fn()); } };
}

for (const method of ['button', 'backdrop', 'Escape']) {
  test(`shell estático: cierra por ${method}, antes y después de actualizar eventos; permite reabrir`, () => {
    const f = fixture();
    for (const refresh of [false, true]) {
      f.open();
      assert.equal(f.get('modal').classList.contains('hidden'), false);
      if (refresh) f.render([['10:00:01', 'info', 'Nuevo evento']]);
      if (method === 'button') f.get('close').dispatch('click');
      else if (method === 'backdrop') f.get('modal').dispatch('click');
      else f.win.dispatch('keydown', { key: 'Escape' });
      assert.equal(f.get('modal').classList.contains('hidden'), true);
    }
    f.open();
    assert.equal(f.get('modal').classList.contains('hidden'), false);
  });
}

test('foco al cierre: vuelve a la fila o al listado si llegó una actualización', () => {
  const f = fixture();
  const row = f.open();
  assert.equal(f.doc.activeElement, f.get('close'));
  f.get('close').dispatch('click');
  assert.equal(f.doc.activeElement, row);
  /* the event left the list: the list itself takes the focus */
  f.open(); f.render([['10:00:01', 'info', 'Nuevo evento']]); f.win.dispatch('keydown', { key: 'Escape' });
  assert.ok(f.doc.activeElement === f.ul);
  assert.equal(f.ul.getAttribute('tabindex'), '-1');
});

test('closing the detail returns the focus to the same event when the list was redrawn meanwhile', () => {
  const f = fixture();
  const alert = (time, msg, key) => [time, 'warn', msg, 'thermal', { key }];
  const other = alert('10:00:02', 'CPU hot', 'cpu');
  const first = alert('10:00:01', 'RAM at 91 %', 'ram');
  for (const [name, ...redraws] of [
    ['a new event', [alert('10:00:03', 'Disk full', 'disk'), other, first]],
    ['the alert repeated twice', [alert('10:00:04', 'RAM at 92 % ×2', 'ram'), other], [other, alert('10:00:05', 'RAM at 93 % ×3', 'ram')]],
  ]) {
    f.render([first, other]);
    const opened = f.open();
    redraws.forEach((events) => f.render(events));
    f.win.dispatch('keydown', { key: 'Escape' });
    assert.equal(opened.isConnected, false, name);
    assert.equal(f.doc.activeElement.getAttribute('data-alert'), 'ram', name);
    assert.equal(f.doc.activeElement.isConnected, true, name);
  }
});

test('a new event does not push the row in use behind "Show more"', () => {
  const events = Array.from({ length: 12 }, (_, i) => [`09:00:${40 - i}`, 'info', `Event ${i}`, 'system']);
  const added = ['10:00:00', 'info', 'New', 'system'];
  for (const dialog of [true, false]) {
    const f = fixture(true, true);
    f.render(events);
    const row = f.ul.children[9];
    row.focus();
    if (dialog) row.dispatch('click');
    f.render([added, ...events]);
    if (dialog) f.win.dispatch('keydown', { key: 'Escape' });
    assert.equal(f.doc.activeElement.getAttribute('data-id'), '09:00:31 Event 9');
    assert.equal(f.doc.activeElement.isConnected, true);
  }
  const f = fixture(true, true);
  f.render(events);
  f.open(); f.render(events.slice(1)); f.win.dispatch('keydown', { key: 'Escape' });
  assert.ok(f.doc.activeElement === f.ul, 'the event is gone: the list takes the focus');
  assert.equal(f.ul.children.length, 10, 'and it does not grow');
});

test('filas accesibles: Enter y Espacio abren; otra tecla no abre', () => {
  const f = fixture();
  for (const key of ['Enter', ' ']) {
    const row = f.ul.children[0];
    assert.equal(row.getAttribute('tabindex'), '0');
    assert.equal(row.getAttribute('role'), 'button');
    assert.equal(row.dispatch('keydown', { key }).defaultPrevented, true);
    assert.equal(f.get('modal').classList.contains('hidden'), false);
    f.get('close').dispatch('click');
  }
  f.ul.children[0].dispatch('keydown', { key: 'ArrowDown' });
  assert.equal(f.get('modal').classList.contains('hidden'), true);
});

test('binding idempotente, clic dentro no cierra, otro key no cierra y ocho idiomas conservan categoría', () => {
  const f = fixture();
  f.open(); f.open();
  f.get('modal').dispatch('click', { target: f.get('body') });
  f.win.dispatch('keydown', { key: 'Enter' });
  assert.equal(f.get('modal').classList.contains('hidden'), false);
  for (const lang of ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
    f.setLang(lang);
    assert.equal(f.get('title').textContent, f.win.t('event.explain.thermal.title'));
    assert.equal(f.get('close').textContent, f.win.t('event.detail.close'));
  }
  let focusCalls = 0;
  f.ul.children[0].focus = () => { focusCalls++; };
  f.get('close').dispatch('click');
  assert.equal(focusCalls, 1, 'un solo listener de cierre tras varias aperturas');
  f.win.dispatch('keydown', { key: 'Escape' });
  assert.equal(focusCalls, 1, 'Escape con modal oculto no cambia el foco');
});

test('sin shell estático: crea un único diálogo y conserva el cierre', () => {
  const f = fixture(false);
  f.open(); f.get('close').dispatch('click'); f.open();
  assert.equal(f.get('modal').getAttribute('role'), 'dialog');
  assert.equal(f.get('modal').getAttribute('aria-modal'), 'true');
  assert.equal(f.get('modal').getAttribute('aria-labelledby'), 'event-detail-title');
  f.win.dispatch('keydown', { key: 'Escape' });
  assert.equal(f.get('modal').classList.contains('hidden'), true);
});

test('10 at a time: "Show 10 more" extends the list and another filter goes back to 10', () => {
  const f = fixture(true, true);
  const many = Array.from({ length: 25 }, (_, i) => [`10:00:${String(i).padStart(2, '0')}`, 'info', `Evento ${i}`, 'thermal']);
  f.render(many);
  assert.equal(f.ul.children.length, 10);
  assert.equal(f.more.hidden, false);
  assert.equal(f.more.textContent, 'Mostrar 10 más'); // the count reaches the label, never a raw {n}
  f.more.dispatch('click');
  assert.equal(f.ul.children.length, 20);
  assert.equal(f.more.textContent, 'Mostrar 5 más');
  f.more.dispatch('click');
  assert.equal(f.ul.children.length, 25);
  assert.equal(f.more.hidden, true);
  f.render(many);   // the backend refresh keeps what the user opened
  assert.equal(f.ul.children.length, 25);
});

test('without paged-list.js or the button, all events are shown', () => {
  const f = fixture();
  const many = Array.from({ length: 25 }, (_, i) => ['10:00:00', 'info', `Evento ${i}`, 'thermal']);
  f.render(many);
  assert.equal(f.ul.children.length, 25);
});
