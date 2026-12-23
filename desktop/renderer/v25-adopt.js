/*
 * Moves existing blocks, with their ids and handlers, into a page of the new layout.
 * Classic IIFE exposing window.RogV25Adopt and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  function adoptPage({ container, t, titleKey, blocks }) {
    const doc = container.ownerDocument;
    const head = doc.createElement('header');
    head.className = 'v25-page-head';
    const title = doc.createElement('h1');
    title.className = 'v25-page-title';
    head.appendChild(title);
    container.appendChild(head);
    for (const id of blocks) {
      const block = doc.getElementById(id);
      if (!block) continue;
      // dashboard.js puts every [data-block] back in the old columns
      block.removeAttribute('data-block');
      block.classList.remove('block', 'dash-hidden');
      block.classList.add('v25-card');
      container.appendChild(block);
    }
    const refreshLabels = () => { title.textContent = t(titleKey); };
    refreshLabels();
    return { update() {}, refreshLabels, destroy() {} };
  }

  const api = { adoptPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25Adopt = api;
})(typeof window !== 'undefined' ? window : null);
