/*
 * Messages in the bottom right corner: they wait while they are read and Escape closes the newest.
 * notify({kind, title, detail?, action?: {label, onClick}, key?}) -> {close()}; closeAll().
 * Every text is written as text. Classic IIFE exposing window.RogV25Notify and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const MAX = 3;
  const MS = 5000;
  const MS_ACTION = 8000;
  // Icon of each kind, then the one to use while the icon set lacks it.
  const ICONS = { ok: ['ok'], info: ['info'], warn: ['warn', 'bell'], error: ['err'] };

  const open = []; // oldest first
  let stack = null;
  let back = null; // where the focus was before it entered the messages
  let listening = false;

  function el(tag, cls) {
    const node = root.document.createElement(tag);
    node.className = cls;
    return node;
  }

  function icon(names) {
    for (const name of names) {
      const svg = root.RogV25Icons?.svg(name, 16);
      if (svg) return svg;
    }
    return '';
  }

  // A closed menu has no boxes on the page.
  const menuOpen = () => Array.from(root.document.querySelectorAll('[role="menu"]')).some((m) => m.getClientRects().length > 0);

  // On the window, capture phase: ahead of every dialog and panel, whatever order the scripts load in.
  function onKey(e) {
    if (e.key !== 'Escape' || e.defaultPrevented || !open.length || menuOpen()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    open[open.length - 1].close();
  }

  function mount() {
    if (!stack) stack = el('div', 'v25-notes');
    if (!stack.isConnected) root.document.body.appendChild(stack);
    if (!listening) root.addEventListener('keydown', onKey, true);
    listening = true;
  }

  function notify({ kind, title, detail, action, key } = {}) {
    const type = Object.prototype.hasOwnProperty.call(ICONS, kind) ? kind : 'info';
    if (key != null) open.find((note) => note.key === key)?.close();
    while (open.length >= MAX) open[0].close();
    mount();

    const card = el('div', `v25-note v25-note-${type}`);
    const mark = el('span', 'v25-note-ico');
    mark.innerHTML = icon(ICONS[type]);
    const text = el('div', 'v25-note-text');
    text.setAttribute('role', type === 'error' ? 'alert' : 'status');
    card.append(mark, text);
    stack.appendChild(card);
    // Filled once it is on the page: a live region that arrives already full is often not read out.
    for (const [cls, value] of [['v25-note-title', title], ['v25-note-detail', detail]]) {
      if (!value) continue;
      const line = el('span', cls);
      line.textContent = String(value);
      text.appendChild(line);
    }

    const button = (cls) => {
      const node = el('button', cls);
      node.type = 'button';
      card.appendChild(node);
      return node;
    };
    const hasAction = Boolean(action?.label && typeof action.onClick === 'function');
    let left = hasAction ? MS_ACTION : MS;
    let since = 0;
    let timer = null;
    let hover = false;
    let focus = false;
    let gone = false;
    const note = { key, close };

    function pause() {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
      left -= Date.now() - since;
    }
    function run() {
      if (gone || hover || focus || timer !== null) return;
      since = Date.now();
      timer = setTimeout(close, left);
    }
    function close() {
      if (gone) return;
      gone = true;
      pause();
      open.splice(open.indexOf(note), 1);
      if (card.contains(root.document.activeElement) && back?.isConnected) back.focus();
      card.remove();
    }

    if (hasAction) {
      const act = button('v25-note-action');
      act.textContent = String(action.label);
      act.addEventListener('click', () => {
        if (gone) return;
        close();
        action.onClick();
      });
    }
    const x = button('v25-note-x');
    x.innerHTML = icon(['x']) || '×';
    const name = root.t?.('common.close');
    x.setAttribute('aria-label', name && name !== 'common.close' ? name : 'Close');
    x.addEventListener('click', close);

    card.addEventListener('mouseenter', () => { hover = true; pause(); });
    card.addEventListener('mouseleave', () => { hover = false; run(); });
    card.addEventListener('focusin', (e) => {
      if (!card.contains(root.document.activeElement)) return; // an open dialog already took the focus back
      if (!stack.contains(e.relatedTarget)) back = e.relatedTarget;
      focus = true;
      pause();
    });
    card.addEventListener('focusout', (e) => {
      if (card.contains(e.relatedTarget)) return;
      focus = false;
      run();
    });

    open.push(note);
    run();
    return { close };
  }

  function closeAll() {
    for (const note of open.slice()) note.close();
  }

  const api = { notify, closeAll };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25Notify = api;
})(typeof window !== 'undefined' ? window : null);
