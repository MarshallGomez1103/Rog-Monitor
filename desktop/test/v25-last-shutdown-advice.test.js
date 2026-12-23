'use strict';
// When nothing names a cause, the advice depends on whether any reading was kept.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLastShutdownCard } = require('../renderer/v25-last-shutdown.js');

const element = () => ({
  nodes: [],
  attrs: {},
  append(...nodes) { this.nodes.push(...nodes); },
  replaceChildren(...nodes) { this.nodes = nodes; },
  setAttribute(name, value) { this.attrs[name] = value; },
  addEventListener() {},
});

const find = (el, name) => (el.attrs['data-v25-shutdown'] === name ? el
  : el.nodes.map((node) => find(node, name)).find(Boolean));

function advice(samples) {
  const container = element();
  const card = createLastShutdownCard({ document: { createElement: element }, window: {}, container, t: (key) => key, storage: null });
  card.update({ last_shutdown: { state: 'forced', id: 'a', at: 1000, cause: 'unrecorded', probably: false, samples } });
  return find(container, 'advice').textContent;
}

test('with readings kept it does not ask to leave the app open, which it was', () => {
  assert.equal(advice([{ ts: 999, ram: 41, cpu_temp: 72 }]), 'lastoff.advice.unrecorded_normal');
});

test('without any reading it asks to leave the app open', () => {
  for (const samples of [[], [{ ts: 999, ram: null, cpu_temp: null }]]) {
    assert.equal(advice(samples), 'lastoff.advice.unrecorded');
  }
});
