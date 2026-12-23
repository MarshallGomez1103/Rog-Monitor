/*
 * v25 Benchmarks page: load tests, their history and the game session.
 * Classic IIFE exposing window.RogV25PageBench and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  function createBenchPage({ container, t }) {
    return root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.bench', blocks: ['bench-block'] });
  }

  const api = { createBenchPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageBench = api;
})(typeof window !== 'undefined' ? window : null);
