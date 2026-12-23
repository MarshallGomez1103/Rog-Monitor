/*
 * v25 Disk usage page: the folder map; leaving it cancels a scan.
 * Classic IIFE exposing window.RogV25PageDiskUsage and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  function createDiskUsagePage({ container, t }) {
    const page = root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.map', blocks: [] });
    return { ...page, enter() { root.RogDiskUsage.enter(container); }, leave() { root.RogDiskUsage.leave(); } };
  }

  const api = { createDiskUsagePage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageDiskUsage = api;
})(typeof window !== 'undefined' ? window : null);
