/*
 * Lists shown 10 at a time with "Show 10 more" (events and "All processes").
 * Pure model: the limit survives live refreshes and only goes back to 10 when
 * what is being looked at changes (filter, order, on open). Classic script (window.RogPagedList)
 * with a CommonJS export to test it without Electron.
 */
(function (root) {
  'use strict';

  const STEP = 10;

  function createPager(step = STEP) {
    const s = Number.isInteger(step) && step > 0 ? step : STEP;
    return { step: s, limit: s };
  }

  /* Rows to paint: the first `limit`. */
  function visible(pager, rows) {
    return (rows || []).slice(0, pager.limit);
  }

  /* How many stay hidden. */
  function hidden(pager, total) {
    return Math.max(0, (total | 0) - pager.limit);
  }

  /* How many the next click adds (10, or the remaining ones if fewer). */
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
   * Button state: hidden if nothing is left; otherwise its text says how many it adds.
   * `t` is the translation function: t('list.more', { n }) and t('list.more_title', { n, total }).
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

  /* Applies buttonState to a <button> (if it exists). */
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
