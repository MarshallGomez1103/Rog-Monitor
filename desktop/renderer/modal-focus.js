'use strict';
/* Foco accesible en los modales (pase de accesibilidad, roadmap P3).
 *
 * Todos los modales son [role="dialog"][aria-modal="true"] que se abren quitando .hidden.
 * Este módulo, sin tocar cada modal:
 *  - al abrir uno, recuerda qué tenía el foco y, si el propio modal no movió el foco adentro,
 *    enfoca el diálogo (tabindex=-1: sin anillo visible, ver styles/a11y.css);
 *  - Tab / Mayús+Tab dan la vuelta dentro del diálogo de arriba (trampa de foco);
 *  - si el foco cae fuera de todo diálogo abierto, vuelve al de arriba;
 *  - al cerrar, devuelve el foco a donde estaba antes de abrir (o al botón del menú
 *    desplegable que contenía ese elemento, si el menú ya se cerró).
 * La lógica pura (isOpen, focusables, nextFocus, topmost) se prueba en Node con un DOM falso.
 */
(function (root) {
  const DIALOG = '[role="dialog"][aria-modal="true"]';
  const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]';

  const hasClass = (el, c) => Boolean(el.classList && el.classList.contains(c));
  const attr = (el, name) => (el.getAttribute ? el.getAttribute(name) : null);

  function isOpen(dialog) {
    return Boolean(dialog) && !dialog.hidden && !hasClass(dialog, 'hidden');
  }

  // Visible dentro del diálogo: ni él ni sus padres (hasta el diálogo) ocultos.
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

  // Qué enfocar al pulsar Tab: null = dejar que el navegador avance (no estamos en un borde).
  function nextFocus(list, current, backwards) {
    if (!list.length) return null;
    const i = list.indexOf(current);
    const last = list.length - 1;
    if (i === -1) return backwards ? list[last] : list[0];
    if (!backwards && i === last) return list[0];
    if (backwards && i === 0) return list[last];
    return null;
  }

  // El de arriba: el último abierto que siga abierto; si no hay historial, el último en el DOM.
  function topmost(open, stack) {
    for (let i = stack.length - 1; i >= 0; i -= 1) if (open.includes(stack[i])) return stack[i];
    return open.length ? open[open.length - 1] : null;
  }

  function install(doc, win) {
    const stack = [];
    const returnTo = new Map();
    const watched = new WeakSet();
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
      if (open && idx === -1) {
        stack.push(dialog);
        returnTo.set(dialog, doc.activeElement);
        // El código del modal suele enfocar su campo/botón justo después de abrir: se le deja.
        later(() => { if (isOpen(dialog) && !dialog.contains(doc.activeElement)) focusDialog(dialog); });
      } else if (!open && idx !== -1) {
        stack.splice(idx, 1);
        const back = returnTo.get(dialog);
        returnTo.delete(dialog);
        const active = doc.activeElement;
        const lost = !active || active === doc.body || dialog.contains(active);
        if (!lost || !back || back === doc.body || back.isConnected === false || typeof back.focus !== 'function') return;
        back.focus();
        // El botón que abrió el modal suele vivir en un menú desplegable ya cerrado (oculto, no
        // enfocable): entonces el foco va al botón de ese menú.
        if (doc.activeElement !== back) {
          const menu = back.closest ? back.closest('.control-menu') : null;
          const toggle = menu && menu.querySelector('[data-menu-toggle]');
          if (toggle) toggle.focus();
        }
      }
    }

    function watch(dialog) {
      if (watched.has(dialog)) return;
      watched.add(dialog);
      new Observer(() => onChange(dialog)).observe(dialog, { attributes: true, attributeFilter: ['class', 'hidden'] });
      if (isOpen(dialog)) onChange(dialog);
    }
    const scan = () => doc.querySelectorAll(DIALOG).forEach(watch);

    function onKeydown(e) {
      if (e.key !== 'Tab' || e.defaultPrevented) return;
      scan(); // modales creados por JS después del arranque
      const open = openDialogs();
      if (!open.length) return;
      const top = topmost(open, stack);
      const list = focusables(top);
      if (!list.length) { e.preventDefault(); focusDialog(top); return; }
      const target = nextFocus(list, doc.activeElement, e.shiftKey);
      if (target) { e.preventDefault(); target.focus(); }
    }

    function onFocusin(e) {
      const open = openDialogs();
      if (!open.length || open.some((d) => d.contains(e.target))) return;
      focusDialog(topmost(open, stack));
    }

    scan();
    // Los modales que crean los módulos (cores, gpu-info, diagnóstico...) se cuelgan de <body>.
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
