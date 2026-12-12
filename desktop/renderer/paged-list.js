/*
 * Listas de 10 en 10 con "Mostrar 10 más" (eventos y "Todos los procesos").
 * Modelo puro: el límite sobrevive a los refrescos en vivo y solo vuelve a 10 cuando
 * cambia lo que se mira (filtro, orden, al abrir). Script clásico (window.RogPagedList)
 * con export CommonJS para probarlo sin Electron.
 */
(function (root) {
  'use strict';

  const STEP = 10;

  function createPager(step = STEP) {
    const s = Number.isInteger(step) && step > 0 ? step : STEP;
    return { step: s, limit: s };
  }

  /* Filas a pintar: las primeras `limit`. */
  function visible(pager, rows) {
    return (rows || []).slice(0, pager.limit);
  }

  /* Cuántas quedan ocultas. */
  function hidden(pager, total) {
    return Math.max(0, (total | 0) - pager.limit);
  }

  /* Cuántas añade el siguiente clic (10, o las que queden si son menos). */
  function nextCount(pager, total) {
    return Math.min(pager.step, hidden(pager, total));
  }

  function more(pager) {
    return { step: pager.step, limit: pager.limit + pager.step };
  }

  function reset(pager) {
    return { step: pager.step, limit: pager.step };
  }

  /*
   * Estado del botón: oculto si no queda nada; si queda, su texto dice cuántas añade.
   * `t` es la función de traducción: t('list.more', { n }) y t('list.more_title', { n, total }).
   */
  function buttonState(pager, total, t) {
    const n = nextCount(pager, total);
    if (n <= 0) return { hidden: true, label: '', title: '' };
    return {
      hidden: false,
      label: t('list.more', { n }),
      title: t('list.more_title', { shown: Math.min(pager.limit, total), total }),
    };
  }

  /* Aplica buttonState a un <button> (si existe). */
  function syncButton(btn, pager, total, t) {
    if (!btn) return;
    const st = buttonState(pager, total, t);
    btn.hidden = st.hidden;
    btn.textContent = st.label;
    btn.title = st.title;
    if (btn.setAttribute) btn.setAttribute('aria-hidden', st.hidden ? 'true' : 'false');
  }

  const api = { STEP, createPager, visible, hidden, nextCount, more, reset, buttonState, syncButton };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogPagedList = api;
})(typeof window !== 'undefined' ? window : null);
