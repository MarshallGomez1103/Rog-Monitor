/*
 * v25 Lighting page: Aura, music mode, saved profiles and external devices.
 * Classic IIFE exposing window.RogV25PageLights and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  function createLightsPage({ container, t }) {
    return root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.light', blocks: ['aura-block'] });
  }

  const api = { createLightsPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageLights = api;
})(typeof window !== 'undefined' ? window : null);
