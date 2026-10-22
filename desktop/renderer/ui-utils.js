/* Utilidades compartidas del renderer; sin dependencias del DOM. */
(function (root) {
  'use strict';

  function escapeHtml(value, nullAsEmpty = true) {
    return String(nullAsEmpty && value == null ? '' : value).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function lsGet(key, fallback = null, storage) {
    try {
      const value = (storage === undefined ? root.localStorage : storage).getItem(key);
      return value == null ? fallback : value;
    } catch (_) { return fallback; }
  }

  function lsSet(key, value, storage) {
    try { (storage === undefined ? root.localStorage : storage).setItem(key, String(value)); }
    catch (_) { /* El almacenamiento puede estar bloqueado. */ }
  }

  function tempClass(temp, limits = [70, 85, 92], classes = ['t-cold', 't-normal', 't-hot', 't-critical'], missing = '') {
    if (temp == null) return missing;
    const [lo, mid, hi] = limits || [70, 85, 92];
    if (temp < lo) return classes[0];
    if (temp < mid) return classes[1];
    if (temp < hi) return classes[2];
    return classes[3];
  }

  const api = { escapeHtml, lsGet, lsSet, tempClass };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogUiUtils = api;
})(typeof window !== 'undefined' ? window : null);
