/*
 * Line icons on a 16x16 grid, stroke 1.3, currentColor.
 * Classic IIFE exposing window.RogV25Icons and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const PATHS = {
    warn: 'M8 2.5L14.5 13.5H1.5zM8 6.5v3.5M8 12h.01',
    sum: 'M2.5 2.5h4.5v4.5h-4.5zM9 2.5h4.5v4.5h-4.5zM2.5 9h4.5v4.5h-4.5zM9 9h4.5v4.5h-4.5z',
    srv: 'M2.5 2.5h11v4h-11zM2.5 9.5h11v4h-11zM5 4.5h.01M5 11.5h.01',
    cpu: 'M4 4h8v8h-8zM6.5 6.5h3v3h-3zM6 1.5v2.5M10 1.5v2.5M6 12v2.5M10 12v2.5M1.5 6h2.5M1.5 10h2.5M12 6h2.5M12 10h2.5',
    mem: 'M1.5 5h13v6h-13zM4 7.5v1.5M6.5 7.5v1.5M9 7.5v1.5M11.5 7.5v1.5',
    gear: 'M6.5 1.5h3l.4 1.8 1.5.8 1.7-.7 1.5 2.6-1.4 1.2v1.6l1.4 1.2-1.5 2.6-1.7-.7-1.5.8-.4 1.8h-3l-.4-1.8-1.5-.8-1.7.7-1.5-2.6 1.4-1.2V7.2L1.6 6l1.5-2.6 1.7.7 1.5-.8zM8 6a2 2 0 1 0 .01 0',
    more: 'M8 3h.01M8 8h.01M8 13h.01',
    menu: 'M2.5 4h11M2.5 8h11M2.5 12h11',
    sun: 'M8 5.5a2.5 2.5 0 1 0 .01 0M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15',
    search: 'M7 2.5a4.5 4.5 0 1 0 .01 0M10.5 10.5l3.5 3.5',
    back: 'M10 3L5 8l5 5',
    globe: 'M8 1.5a6.5 6.5 0 1 0 .01 0M1.5 8h13M8 1.5c2 2 2 11 0 13M8 1.5c-2 2-2 11 0 13',
    palette: 'M8 1.5a6.5 6.5 0 0 0 0 13c1 0 1.5-.6 1.5-1.3 0-1.2-1-1.4-1-2.2s.6-1.3 1.5-1.3h1.5a3 3 0 0 0 3-3c0-2.9-2.9-5.2-6.5-5.2zM5 7h.01M7 4.5h.01M10.5 5h.01',
    chart: 'M2 13.5h12M3.5 11l3-4 2.5 2.5L13 4',
    bolt: 'M9 1.5L3.5 9h4l-1 5.5L12 7H8z',
    fan: 'M8 6.5a1.5 1.5 0 1 0 .01 0M8 6.5C8 3 9 1.5 10.5 2s1 3-2.5 4.5M9.5 8c3.5 0 5 1 4.5 2.5s-3 1-4.5-2.5M6.5 8c-3.5 0-5-1-4.5-2.5s3-1 4.5 2.5M8 9.5c0 3.5-1 5-2.5 4.5s-1-3 2.5-4.5',
    bell: 'M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11zM6.5 14h3',
    layers: 'M8 2l6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3',
    bulb: 'M5.5 10a4 4 0 1 1 5 0v1.5h-5zM6 14h4',
    lock: 'M4 7.5h8v6.5h-8zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5',
    term: 'M2 3h12v10h-12zM4.5 6.5l2 1.5-2 1.5M8 10h3',
    wrench: 'M10.5 2a3 3 0 0 0-2.8 4.1L2.5 11.3l2.2 2.2 5.2-5.2A3 3 0 0 0 14 5.5l-2 1-1.5-1.5 1-2A3 3 0 0 0 10.5 2z',
    info: 'M8 1.5a6.5 6.5 0 1 0 .01 0M8 7v4.5M8 4.5h.01',
    kb: 'M1.5 4h13v8h-13zM4 6.5h.01M6.5 6.5h.01M9 6.5h.01M11.5 6.5h.01M5 9.5h6',
    help: 'M8 1.5a6.5 6.5 0 1 0 .01 0M6 6a2 2 0 1 1 2.5 1.9c-.4.2-.5.5-.5 1.1M8 11.5h.01',
    up: 'M8 13V3M4 7l4-4 4 4',
    quit: 'M6 2.5H3v11h3M10 5l3 3-3 3M13 8H6',
    ok: 'M3 8.5l3 3 7-7',
    err: 'M8 1.5a6.5 6.5 0 1 0 .01 0M5.5 5.5l5 5M10.5 5.5l-5 5',
    x: 'M4 4l8 8M12 4l-8 8',
  };

  function svg(name, size = 16) {
    if (!Object.prototype.hasOwnProperty.call(PATHS, name)) return '';
    const n = Number(size) > 0 ? Number(size) : 16;
    return `<svg width="${n}" height="${n}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${PATHS[name]}"></path></svg>`;
  }

  const api = { svg };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25Icons = api;
})(typeof window !== 'undefined' ? window : null);
