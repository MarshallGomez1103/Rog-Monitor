/*
 * v25 Events page: the event list, its filters and the export.
 * Classic IIFE exposing window.RogV25PageEvents and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  function createEventsPage({ container, t }) {
    return root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.ev', blocks: ['events-block'] });
  }

  const api = { createEventsPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageEvents = api;
})(typeof window !== 'undefined' ? window : null);
