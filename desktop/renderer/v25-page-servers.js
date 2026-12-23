/*
 * v25 Servers page: the SSH fleet, connected only while the page is on screen.
 * Classic IIFE exposing window.RogV25PageServers and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  function createServersPage({ container, t }) {
    const page = root.RogV25Adopt.adoptPage({ container, t, titleKey: 'v25.page.srv', blocks: [] });
    return { ...page, enter() { root.RogFleet.enter(container); }, leave() { root.RogFleet.leave(); } };
  }

  const api = { createServersPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageServers = api;
})(typeof window !== 'undefined' ? window : null);
