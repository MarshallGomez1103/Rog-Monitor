'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const MODULE_PATH = path.join(__dirname, '..', 'renderer', 'v25-graph.js');
const G = require(MODULE_PATH);

function createFakeDocument() {
  let created = 0;

  function makeNode(tag, ns) {
    created += 1;
    const attrs = Object.create(null);
    const node = {
      tagName: tag,
      namespaceURI: ns || null,
      className: '',
      textContent: '',
      style: {},
      children: [],
      attributes: attrs,
      ownerDocument: null,
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs[key] = val;
        if (key === 'class') this.className = val;
      },
      getAttribute(k) {
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      replaceChildren(...nodes) {
        this.children = nodes.slice();
      },
      querySelector(selector) {
        return findFirst(this, selector);
      },
    };
    node.ownerDocument = doc;
    return node;
  }

  function matches(node, selector) {
    if (selector.startsWith('.')) {
      const target = selector.slice(1);
      return String(node.className || '').split(/\s+/).includes(target);
    }
    return String(node.tagName || '').toLowerCase() === selector.toLowerCase();
  }

  function findFirst(root, selector) {
    for (const child of root.children) {
      if (matches(child, selector)) return child;
      const nested = findFirst(child, selector);
      if (nested) return nested;
    }
    return null;
  }

  const doc = {
    createElement(tag) {
      return makeNode(tag, null);
    },
    createElementNS(ns, tag) {
      return makeNode(tag, ns);
    },
    getCreatedCount() {
      return created;
    },
  };

  return doc;
}

test('WINDOWS exposes 1m, 3m, and 15m sample capacities', () => {
  assert.deepEqual(G.WINDOWS, { '1m': 60, '3m': 180, '15m': 900 });
});

test('createRingBuffer defaults to 900 slots filled with NaN and preserves 0 vs null/undefined', () => {
  const rb = G.createRingBuffer();
  assert.equal(rb.latest(), null);

  const initial = rb.slice(60);
  assert.equal(initial.length, 60);
  assert.ok(initial.every((v) => Number.isNaN(v)));

  rb.push(0);
  assert.equal(rb.latest(), 0);

  rb.push(null);
  assert.equal(rb.latest(), null);

  rb.push(undefined);
  rb.push(NaN);
  rb.push(Infinity);
  rb.push('42');
  rb.push(17.5);
  assert.equal(rb.latest(), 17.5);

  const last7 = rb.slice(7);
  assert.equal(last7.length, 7);
  assert.equal(last7[0], 0);
  assert.ok(Number.isNaN(last7[1]));
  assert.ok(Number.isNaN(last7[2]));
  assert.ok(Number.isNaN(last7[3]));
  assert.ok(Number.isNaN(last7[4]));
  assert.ok(Number.isNaN(last7[5]));
  assert.equal(last7[6], 17.5);
});

test('createRingBuffer wraps around cleanly across 60, 180, and 900 sample windows', () => {
  const rb = G.createRingBuffer(900);
  for (let i = 1; i <= 1050; i += 1) {
    rb.push(i);
  }

  assert.equal(rb.latest(), 1050);

  const w1 = rb.slice(G.WINDOWS['1m']);
  assert.equal(w1.length, 60);
  assert.equal(w1[0], 991);
  assert.equal(w1[59], 1050);

  const w3 = rb.slice(G.WINDOWS['3m']);
  assert.equal(w3.length, 180);
  assert.equal(w3[0], 871);
  assert.equal(w3[179], 1050);

  const w15 = rb.slice(G.WINDOWS['15m']);
  assert.equal(w15.length, 900);
  assert.equal(w15[0], 151);
  assert.equal(w15[899], 1050);
});

test('createRingBuffer.fill replaces state deterministically and keeps newest up to capacity', () => {
  const rb = G.createRingBuffer(5);
  rb.push(99);
  rb.fill([1, 2, null, 4, 5, 6, 7]);
  assert.equal(rb.latest(), 7);
  const out = rb.slice(5);
  assert.equal(out.length, 5);
  assert.ok(Number.isNaN(out[0]));
  assert.deepEqual(out.slice(1), [4, 5, 6, 7]);
});

test('buildGraphPaths handles empty, single-point, and constant-zero series without NaN', () => {
  assert.deepEqual(G.buildGraphPaths([]), { line: '', area: '', count: 0 });
  assert.deepEqual(G.buildGraphPaths([null, NaN, undefined]), { line: '', area: '', count: 0 });

  const single = G.buildGraphPaths([50]);
  assert.equal(single.count, 1);
  assert.ok(single.line.startsWith('M'));
  assert.ok(single.line.includes(' L'));
  assert.ok(single.area.endsWith(' Z'));
  assert.ok(!/NaN/.test(single.line + single.area));

  const sparseSingle = G.buildGraphPaths([NaN, NaN, 50]);
  assert.equal(sparseSingle.count, 1);
  assert.ok(sparseSingle.line.startsWith('M'));
  assert.ok(sparseSingle.area.endsWith(' Z'));
  assert.ok(!/NaN/.test(sparseSingle.line + sparseSingle.area));

  const zeros = G.buildGraphPaths([0, 0, 0, 0]);
  assert.equal(zeros.count, 4);
  assert.equal(zeros.line, 'M0 100 L200 100 L400 100 L600 100');
  assert.equal(zeros.area, 'M0 100 L200 100 L400 100 L600 100 L600 100 L0 100 Z');
});

test('buildGraphPaths splits contiguous segments across NaN/null gaps and clamps overflow', () => {
  const gapped = G.buildGraphPaths([20, 40, null, NaN, 60, 80]);
  assert.equal(gapped.count, 4);
  const moveCommands = gapped.line.match(/M/g) || [];
  const closeCommands = gapped.area.match(/Z/g) || [];
  assert.equal(moveCommands.length, 2);
  assert.equal(closeCommands.length, 2);
  assert.equal(gapped.line, 'M0 80 L120 60 M480 40 L600 20');
  assert.equal(
    gapped.area,
    'M0 80 L120 60 L120 100 L0 100 Z M480 40 L600 20 L600 100 L480 100 Z'
  );

  const clamped = G.buildGraphPaths([-50, 50, 200], { min: 0, max: 100, width: 300, height: 50 });
  assert.equal(clamped.count, 3);
  assert.equal(clamped.line, 'M0 50 L150 25 L300 0');
  assert.equal(clamped.area, 'M0 50 L150 25 L300 0 L300 50 L0 50 Z');
});

test('buildGridMarkup renders interior SVG grid lines with non-scaling-stroke', () => {
  const grid = G.buildGridMarkup(600, 100, 10, 5);
  const lines = grid.match(/<line\b/g) || [];
  assert.equal(lines.length, 13);
  assert.ok(grid.includes('stroke: var(--grid)'));
  assert.ok(grid.includes('vector-effect="non-scaling-stroke"'));
  assert.ok(grid.includes('x1="60"'));
  assert.ok(grid.includes('y1="80"'));
});

test('renderGraphSvg supports full, mini, thumb, secondary series, and escaped labels', () => {
  const fullHtml = G.renderGraphSvg({
    resource: 'cpu',
    secondaryResource: 'mem',
    height: 140,
    grid: true,
    tl: 'CPU <total>',
    tr: '64%',
    bl: '60s',
    br: 'now',
    samples: [10, 50, 90],
    secondarySamples: [20, 40, 60],
  });
  assert.ok(fullHtml.includes('var(--cpu)'));
  assert.ok(fullHtml.includes('var(--cpuf)'));
  assert.ok(fullHtml.includes('height: 140px'));
  assert.ok(fullHtml.includes('stroke-dasharray: 3 2'));
  assert.ok(fullHtml.includes('var(--mem)'));
  assert.ok(fullHtml.includes('CPU &lt;total&gt;'));
  assert.ok(!fullHtml.includes('<total>'));
  assert.ok(fullHtml.includes('v25-gl'));

  const miniHtml = G.renderGraphSvg({
    resource: 'gpu',
    mini: true,
    tl: 'ignored',
    samples: [25, 75],
  });
  assert.ok(!miniHtml.includes('v25-gl'));
  assert.ok(miniHtml.includes('var(--gpu)'));

  const thumbHtml = G.renderGraphSvg({
    resource: 'net',
    thumb: true,
    samples: [15, 35, 55],
  });
  assert.ok(thumbHtml.includes('class="v25-thumb"'));
  assert.ok(thumbHtml.includes('width: 64px'));
  assert.ok(thumbHtml.includes('height: 42px'));
  assert.ok(!thumbHtml.includes('stroke: var(--grid)'));
  assert.ok(!thumbHtml.includes('v25-gl'));

  const safeFallback = G.renderGraphSvg({ resource: 'bad"injection', samples: [10, 20] });
  assert.ok(safeFallback.includes('var(--cpu)'));
  assert.ok(!safeFallback.includes('bad"injection'));
});

test('createGraphController mutates path d attributes in-place with zero DOM node recreation', () => {
  const doc = createFakeDocument();
  const root = doc.createElement('div');
  const createdBefore = doc.getCreatedCount();

  const ctrl = G.createGraphController(root, {
    document: doc,
    resource: 'cpu',
    secondaryResource: 'fan',
    height: 120,
    grid: true,
    tl: 'CPU',
    tr: '12%',
    bl: '3m',
    br: 'now',
  });

  const createdAfterInit = doc.getCreatedCount();
  assert.ok(createdAfterInit > createdBefore);

  const areaEl = root.querySelector('.v25-graph-area');
  const lineEl = root.querySelector('.v25-graph-line');
  const line2El = root.querySelector('.v25-graph-line2');
  assert.ok(areaEl && lineEl && line2El);

  ctrl.update([10, 50, 90], [20, 30, 40]);
  assert.equal(doc.getCreatedCount(), createdAfterInit);
  assert.equal(root.querySelector('.v25-graph-area'), areaEl);
  assert.equal(root.querySelector('.v25-graph-line'), lineEl);
  assert.equal(root.querySelector('.v25-graph-line2'), line2El);
  assert.equal(lineEl.getAttribute('d'), 'M0 90 L300 50 L600 10');
  assert.equal(areaEl.getAttribute('d'), 'M0 90 L300 50 L600 10 L600 100 L0 100 Z');
  assert.equal(line2El.getAttribute('d'), 'M0 80 L300 70 L600 60');

  for (let i = 0; i < 10; i += 1) {
    ctrl.update([i, i + 10, i + 20], [5, 15, 25]);
  }
  assert.equal(doc.getCreatedCount(), createdAfterInit);

  ctrl.setLabels({ tr: '48%', br: 'updated' });
  const topRow = root.children[0].children[0];
  const botRow = root.children[0].children[2];
  assert.equal(topRow.children[1].textContent, '48%');
  assert.equal(botRow.children[1].textContent, 'updated');

  ctrl.destroy();
  assert.equal(root.children.length, 0);
});

test('attaches window.RogV25Graph in browser context and renders initial samples', () => {
  const src = fs.readFileSync(MODULE_PATH, 'utf8');
  const win = {};
  vm.runInNewContext(src, { window: win });
  assert.ok(win.RogV25Graph);
  assert.deepEqual({ ...win.RogV25Graph.WINDOWS }, { '1m': 60, '3m': 180, '15m': 900 });

  const doc = createFakeDocument();
  const root = doc.createElement('div');
  win.RogV25Graph.createGraphController(root, {
    document: doc,
    resource: 'bat',
    samples: [25, 75],
  });
  assert.equal(root.querySelector('.v25-graph-line').getAttribute('d'), 'M0 75 L600 25');
});

test('createGraphController also updates path d in-place when root only exposes innerHTML + querySelector', () => {
  const makePath = () => {
    let d = '';
    return {
      setAttribute(k, v) {
        if (k === 'd') d = String(v);
      },
      getAttribute(k) {
        return k === 'd' ? d : null;
      },
    };
  };
  const paths = {
    '.v25-graph-area': makePath(),
    '.v25-graph-line': makePath(),
    '.v25-graph-line2': makePath(),
  };
  let innerHtmlWrites = 0;
  let lastHtml = '';
  const root = {
    get innerHTML() {
      return lastHtml;
    },
    set innerHTML(v) {
      innerHtmlWrites += 1;
      lastHtml = String(v);
    },
    querySelector(sel) {
      return paths[sel] || null;
    },
  };

  const ctrl = G.createGraphController(root, { resource: 'mem', secondaryResource: 'tmp' });
  assert.equal(innerHtmlWrites, 1);
  ctrl.update([20, 80], [40, 60]);
  assert.equal(innerHtmlWrites, 1);
  assert.equal(paths['.v25-graph-line'].getAttribute('d'), 'M0 80 L600 20');
  assert.equal(paths['.v25-graph-line2'].getAttribute('d'), 'M0 60 L600 40');
});

test('frame render microbenchmark: 100 ticks of 6 summary graphs (180 samples) + 12 thumbs (40 samples) has median < 4.0 ms', () => {
  const doc = createFakeDocument();
  const summaryCtrls = [];
  const summaryBuffers = [];
  const thumbCtrls = [];
  const thumbBuffers = [];
  const resources = ['cpu', 'mem', 'gpu', 'disk', 'net', 'fan'];

  for (let i = 0; i < 6; i += 1) {
    const rb = G.createRingBuffer(180);
    for (let j = 0; j < 180; j += 1) rb.push(((i * 13 + j) % 95) + 2);
    const root = doc.createElement('div');
    summaryBuffers.push(rb);
    summaryCtrls.push(
      G.createGraphController(root, {
        document: doc,
        resource: resources[i],
        secondaryResource: i === 4 ? 'tmp' : undefined,
        height: 120,
      })
    );
  }

  for (let i = 0; i < 12; i += 1) {
    const rb = G.createRingBuffer(60);
    for (let j = 0; j < 40; j += 1) rb.push(((i * 7 + j) % 90) + 5);
    const root = doc.createElement('div');
    thumbBuffers.push(rb);
    thumbCtrls.push(
      G.createGraphController(root, {
        document: doc,
        resource: resources[i % resources.length],
        thumb: true,
      })
    );
  }

  const createdBaseline = doc.getCreatedCount();
  const durations = [];

  for (let tick = 0; tick < 100; tick += 1) {
    const t0 = performance.now();
    for (let i = 0; i < 6; i += 1) {
      summaryBuffers[i].push((tick * 11 + i * 17) % 100);
      const samples = summaryBuffers[i].slice(180);
      summaryCtrls[i].update(samples, i === 4 ? samples : undefined);
    }
    for (let i = 0; i < 12; i += 1) {
      thumbBuffers[i].push((tick * 5 + i * 9) % 100);
      thumbCtrls[i].update(thumbBuffers[i].slice(40));
    }
    durations.push(performance.now() - t0);
  }

  assert.equal(doc.getCreatedCount(), createdBaseline);

  const sorted = durations.slice().sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];

  assert.ok(
    median < 4.0,
    `Expected median tick < 4.0 ms, got median=${median.toFixed(3)} ms, p95=${p95.toFixed(3)} ms`
  );
});
