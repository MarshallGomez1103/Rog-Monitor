'use strict';
/* Accessible focus in modals (accessibility pass, roadmap P3).
 *
 * Every modal is [role="dialog"][aria-modal="true"] and opens by removing .hidden.
 * This module, without touching each modal:
 *  - when one opens, remembers what had focus and, if the modal itself did not move focus inside,
 *    focuses the dialog (tabindex=-1: no visible ring, see styles/a11y.css);
 *  - Tab / Shift+Tab wrap around inside the top dialog (focus trap);
 *  - if focus lands outside every open dialog, it goes back to the top one;
 *  - when it closes, returns focus to where it was before opening (or to the button of the
 *    dropdown menu that held that element, if the menu has already closed);
 *  - every .modal has its close button first in its card, and Escape presses that button on the
 *    top dialog only.
 * The pure logic (isOpen, focusables, nextFocus, topmost) is tested in Node with a fake DOM.
 */
(function (root) {
  const DIALOG = '[role="dialog"][aria-modal="true"]';
  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

  const hasClass = (el, c) => Boolean(el.classList && el.classList.contains(c));
  const attr = (el, name) => (el.getAttribute ? el.getAttribute(name) : null);

  function isOpen(dialog) {
    return Boolean(dialog) && !dialog.hidden && !hasClass(dialog, 'hidden');
  }

  // Visible inside the dialog: neither it nor its parents (up to the dialog) hidden.
  function visibleWithin(el, dialog) {
    for (let n = el; n && n !== dialog; n = n.parentNode) {
      if (n.hidden || hasClass(n, 'hidden') || attr(n, 'aria-hidden') === 'true') return false;
    }
    if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
    return true;
  }

  function focusables(dialog) {
    return Array.from(dialog.querySelectorAll(FOCUSABLE)).filter((el) =>
      !el.disabled && attr(el, 'tabindex') !== '-1' && !(el.type === 'hidden') && visibleWithin(el, dialog));
  }

  // What to focus on Tab: null = let the browser advance (we are not at an edge).
  function nextFocus(list, current, backwards) {
    if (!list.length) return null;
    const i = list.indexOf(current);
    const last = list.length - 1;
    if (i === -1) return backwards ? list[last] : list[0];
    if (!backwards && i === last) return list[0];
    if (backwards && i === 0) return list[last];
    return null;
  }

  // The top one: the last opened that is still open; if there is no history, the last one in the DOM.
  function topmost(open, stack) {
    for (let i = stack.length - 1; i >= 0; i -= 1) if (open.includes(stack[i])) return stack[i];
    return open.length ? open[open.length - 1] : null;
  }

  // One close button per .modal, first in its card (top right, first for keyboard and screen reader).
  // The dialog's own button is moved, so its id and handlers stay. A dialog without one gets a button
  // that does what a click outside the card does.
  function closeButton(dialog, doc, win) {
    if (!hasClass(dialog, 'modal') || !dialog.querySelector) return null;
    const card = dialog.querySelector('.modal-card');
    if (!card) return null;
    let button = card.querySelector('.modal-close');
    if (!button) {
      button = doc.createElement('button');
      button.setAttribute('type', 'button');
      button.setAttribute('class', 'modal-close');
      button.setAttribute('data-i18n', 'common.close');
      button.textContent = win.t ? win.t('common.close') : 'Close';
      button.addEventListener('click', () => dialog.click());
    }
    if (card.firstChild !== button) card.insertBefore(button, card.firstChild);
    return button;
  }

  function install(doc, win) {
    const stack = [];
    const returnTo = new Map();
    const watched = new WeakSet();
    const focused = []; // the last few focused elements, oldest first
    const Observer = win.MutationObserver;
    const later = (fn) => (win.setTimeout ? win.setTimeout(fn, 0) : fn());

    const openDialogs = () => Array.from(doc.querySelectorAll(DIALOG)).filter(isOpen);
    function focusDialog(dialog) {
      if (attr(dialog, 'tabindex') === null) dialog.setAttribute('tabindex', '-1');
      dialog.focus();
    }

    function onChange(dialog) {
      const open = isOpen(dialog);
      const idx = stack.indexOf(dialog);
      if (open) closeButton(dialog, doc, win); // its module may have filled the card since
      if (open && idx === -1) {
        stack.push(dialog);
        // A dialog that focused its own button before this ran: the opener is the focus before that.
        const now = doc.activeElement;
        const inside = now && dialog.contains(now);
        returnTo.set(dialog, inside ? focused.filter((el) => !dialog.contains(el)).pop() : now);
        // The modal's code usually focuses its field/button right after opening: leave it.
        later(() => { if (isOpen(dialog) && !dialog.contains(doc.activeElement)) focusDialog(dialog); });
      } else if (!open && idx !== -1) {
        stack.splice(idx, 1);
        const back = returnTo.get(dialog);
        returnTo.delete(dialog);
        const active = doc.activeElement;
        const lost = !active || active === doc.body || dialog.contains(active);
        if (!lost || !back || back === doc.body || back.isConnected === false || typeof back.focus !== 'function') return;
        back.focus();
        // The button that opened the modal usually lives in a dropdown menu that is already closed (hidden, not
        // focusable): then focus goes to that menu's button.
        if (doc.activeElement !== back) {
          const menu = back.closest ? back.closest('.control-menu') || back.closest('[role="menu"]') : null;
          const toggle = menu && (menu.querySelector('[data-menu-toggle]')
            || (menu.id && doc.querySelector(`[aria-controls="${menu.id}"]`)));
          if (toggle) toggle.focus();
        }
      }
    }

    function watch(dialog) {
      if (watched.has(dialog)) return;
      watched.add(dialog);
      closeButton(dialog, doc, win);
      new Observer(() => onChange(dialog)).observe(dialog, { attributes: true, attributeFilter: ['class', 'hidden'] });
      if (isOpen(dialog)) onChange(dialog);
    }
    const scan = () => doc.querySelectorAll(DIALOG).forEach(watch);

    function onKeydown(e) {
      if (e.key !== 'Tab' || e.defaultPrevented) return;
      scan(); // modals created by JS after start-up
      const open = openDialogs();
      if (!open.length) return;
      const top = topmost(open, stack);
      const list = focusables(top);
      if (!list.length) { e.preventDefault(); focusDialog(top); return; }
      const target = nextFocus(list, doc.activeElement, e.shiftKey);
      if (target) { e.preventDefault(); target.focus(); }
    }

    // Nothing below the top dialog hears the key. A dialog that uses Escape itself keeps it
    // (preventDefault or stopPropagation, or the screen test of Diagnostics).
    function onEscape(e) {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (isOpen(doc.querySelector('#diag-display-overlay'))) return;
      scan();
      const open = openDialogs();
      const close = open.length ? closeButton(topmost(open, stack), doc, win) : null;
      if (!close) return;
      e.preventDefault();
      e.stopImmediatePropagation?.();
      close.click();
    }

    function onFocusin(e) {
      focused.push(e.target);
      if (focused.length > 4) focused.shift();
      const open = openDialogs();
      if (!open.length || open.some((d) => d.contains(e.target))) return;
      focusDialog(topmost(open, stack));
    }

    scan();
    // The modals that modules create (cores, gpu-info, diagnostics...) are attached to <body>.
    new Observer((records) => {
      for (const r of records) {
        for (const n of r.addedNodes || []) {
          if (n.nodeType !== 1) continue;
          if (n.matches && n.matches(DIALOG)) watch(n);
          if (n.querySelectorAll) n.querySelectorAll(DIALOG).forEach(watch);
        }
      }
    }).observe(doc.body, { childList: true });
    doc.addEventListener('keydown', onKeydown, true);
    doc.addEventListener('keydown', onEscape); // after the capture handlers of the dialogs
    doc.addEventListener('focusin', onFocusin, true);
    return { stack, scan, onKeydown, onFocusin };
  }

  const api = { DIALOG, FOCUSABLE, isOpen, focusables, nextFocus, topmost, install };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) {
    root.RogModalFocus = api;
    if (root.document && root.MutationObserver) install(root.document, root);
  }
}(typeof window !== 'undefined' ? window : null));
