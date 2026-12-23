/*
 * Ring-buffered SVG time-series graph component and controller.
 * Pure UMD/IIFE module: exposes window.RogV25Graph and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const DEFAULT_CAPACITY = 900;
  const WINDOWS = Object.freeze({ '1m': 60, '3m': 180, '15m': 900 });
  const RESOURCES = new Set(['cpu', 'mem', 'gpu', 'disk', 'net', 'fan', 'bat', 'tmp']);
  let gradients = 0;

  function round1(n) {
    const r = Math.round(n * 10) / 10;
    return r === 0 ? 0 : r;
  }

  function positiveOr(val, fallback) {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  }

  function finiteOr(val, fallback) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function sanitizeResource(res, fallback) {
    return typeof res === 'string' && RESOURCES.has(res) ? res : fallback;
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function createRingBuffer(capacity) {
    const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : DEFAULT_CAPACITY;
    const buf = new Float64Array(cap);
    buf.fill(NaN);
    let head = 0;
    let size = 0;

    function push(value) {
      const n = typeof value === 'number' && Number.isFinite(value) ? (value === 0 ? 0 : value) : NaN;
      buf[head] = n;
      head = (head + 1) % cap;
      if (size < cap) size += 1;
    }

    function slice(windowSize) {
      const requested = windowSize === undefined ? cap : Math.floor(Number(windowSize));
      if (!Number.isFinite(requested) || requested <= 0) return [];
      const n = Math.min(requested, cap);
      const out = new Array(n);
      const take = Math.min(size, n);
      const pad = n - take;
      for (let i = 0; i < pad; i += 1) out[i] = NaN;
      const start = (head - take + cap) % cap;
      for (let i = 0; i < take; i += 1) out[pad + i] = buf[(start + i) % cap];
      return out;
    }

    function fill(values) {
      buf.fill(NaN);
      head = 0;
      size = 0;
      if (!values || typeof values.length !== 'number') return;
      const start = values.length > cap ? values.length - cap : 0;
      for (let i = start; i < values.length; i += 1) push(values[i]);
    }

    function latest() {
      if (size === 0) return null;
      const v = buf[(head - 1 + cap) % cap];
      return Number.isFinite(v) ? v : null;
    }

    return { capacity: cap, push, slice, fill, latest };
  }

  function buildGraphPaths(samples, opts) {
    if (!samples || !samples.length) return { line: '', area: '', count: 0 };

    const o = opts || {};
    const width = positiveOr(o.width, 600);
    const height = positiveOr(o.height, 100);
    const min = finiteOr(o.min, 0);
    const rawMax = finiteOr(o.max, 100);
    const max = rawMax > 0 && rawMax > min ? rawMax : min < 100 ? 100 : min + 100;
    const span = max - min;
    const n = samples.length;
    const baseY = round1(height);

    const lineSegs = [];
    const areaSegs = [];
    let count = 0;
    let runPts = [];
    let runFirstIdx = -1;
    let runStartX = 0;
    let runStartY = 0;
    let runLastX = 0;

    function flushRun() {
      const len = runPts.length;
      if (len === 0) return;
      if (len === 1) {
        let x0;
        let x1;
        if (n === 1) {
          x0 = 0;
          x1 = round1(width);
        } else {
          const step = width / (n - 1);
          const half = Math.max(0.5, Math.min(step, 4));
          if (runFirstIdx === 0) {
            x0 = 0;
            x1 = round1(Math.min(width, half));
          } else if (runFirstIdx === n - 1) {
            x0 = round1(Math.max(0, width - half));
            x1 = round1(width);
          } else {
            x0 = round1(Math.max(0, runStartX - half * 0.5));
            x1 = round1(Math.min(width, runStartX + half * 0.5));
          }
        }
        const seg = 'M' + x0 + ' ' + runStartY + ' L' + x1 + ' ' + runStartY;
        lineSegs.push(seg);
        areaSegs.push(seg + ' L' + x1 + ' ' + baseY + ' L' + x0 + ' ' + baseY + ' Z');
      } else {
        const seg = 'M' + runPts.join(' L');
        lineSegs.push(seg);
        areaSegs.push(seg + ' L' + runLastX + ' ' + baseY + ' L' + runStartX + ' ' + baseY + ' Z');
      }
      runPts = [];
      runFirstIdx = -1;
    }

    for (let i = 0; i < n; i += 1) {
      const v = samples[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        flushRun();
        continue;
      }
      count += 1;
      let norm = (v - min) / span;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      const x = n > 1 ? round1((i * width) / (n - 1)) : 0;
      const y = round1(height - norm * height);
      if (runPts.length === 0) {
        runFirstIdx = i;
        runStartX = x;
        runStartY = y;
      }
      runLastX = x;
      runPts.push(x + ' ' + y);
    }
    flushRun();

    if (count === 0) return { line: '', area: '', count: 0 };
    return { line: lineSegs.join(' '), area: areaSegs.join(' '), count };
  }

  // Range that follows the data, in steps of 5 so it does not move every second. `floor` fixes the bottom.
  function zoomRange(samples, floor) {
    const seen = samples.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (!seen.length) return null;
    const min = floor === undefined ? Math.floor(Math.min(...seen) / 5) * 5 : floor;
    return { min, max: Math.max(min + 10, Math.ceil(Math.max(...seen) / 5) * 5) };
  }

  // The unit of a scale label: '100 °C' gives '°C'; a label that is no number gives none.
  function unitOf(label) {
    const m = /^[\d.,]+\s*(\D.*)$/.exec(String(label || '').trim());
    return m ? m[1] : '';
  }

  function agoText(seconds) {
    const catalog = root && root.RogChartsCatalog;
    if (catalog && typeof root.t === 'function') return catalog.agoText(seconds);
    return seconds < 1 ? 'now' : `${seconds} s ago`;
  }

  function gridLineSpecs(width, height, cols, rows) {
    const w = positiveOr(width, 600);
    const h = positiveOr(height, 100);
    const c = Math.floor(positiveOr(cols, 10));
    const r = Math.floor(positiveOr(rows, 5));
    const specs = [];
    for (let i = 1; i < c; i += 1) {
      const x = round1((i * w) / c);
      specs.push({ x1: x, y1: 0, x2: x, y2: round1(h) });
    }
    for (let j = 1; j < r; j += 1) {
      const y = round1((j * h) / r);
      specs.push({ x1: 0, y1: y, x2: round1(w), y2: y });
    }
    return specs;
  }

  function buildGridMarkup(width, height, cols, rows) {
    const specs = gridLineSpecs(width, height, cols, rows);
    let out = '';
    for (let i = 0; i < specs.length; i += 1) {
      const s = specs[i];
      out +=
        '<line x1="' + s.x1 + '" y1="' + s.y1 + '" x2="' + s.x2 + '" y2="' + s.y2 +
        '" style="stroke: var(--grid)" vector-effect="non-scaling-stroke"></line>';
    }
    return out;
  }

  function normalizeGraphOpts(opts) {
    const o = opts || {};
    const thumb = Boolean(o.thumb);
    const viewWidth = positiveOr(o.width, 600);
    const viewHeight = positiveOr(o.viewHeight, 100);
    return {
      resource: sanitizeResource(o.resource, 'cpu'),
      secondaryResource: o.secondaryResource ? sanitizeResource(o.secondaryResource, null) : null,
      height: positiveOr(o.height, 120),
      viewWidth,
      viewHeight,
      grid: thumb ? false : o.grid !== false,
      mini: Boolean(o.mini),
      thumb,
      cols: positiveOr(o.cols, 10),
      rows: positiveOr(o.rows, 5),
      axis: Boolean(o.axis),
      min: finiteOr(o.min, 0),
      max: o.max,
      secondaryMin: o.secondaryMin !== undefined ? finiteOr(o.secondaryMin, 0) : finiteOr(o.min, 0),
      secondaryMax: o.secondaryMax !== undefined ? o.secondaryMax : o.max,
      tl: o.tl != null ? String(o.tl) : '',
      tr: o.tr != null ? String(o.tr) : '',
      bl: o.bl != null ? String(o.bl) : '',
      br: o.br != null ? String(o.br) : '',
    };
  }

  function renderLabelRow(left, right) {
    if (!left && !right) return '';
    return '<div class="v25-gl"><span>' + escapeHtml(left) + '</span><span>' + escapeHtml(right) + '</span></div>';
  }

  function renderGraphSvg(opts) {
    const o = opts || {};
    const cfg = normalizeGraphOpts(o);
    const primary = buildGraphPaths(o.samples, {
      width: cfg.viewWidth,
      height: cfg.viewHeight,
      min: cfg.min,
      max: cfg.max,
    });
    const sec = cfg.secondaryResource
      ? buildGraphPaths(o.secondarySamples, {
          width: cfg.viewWidth,
          height: cfg.viewHeight,
          min: cfg.secondaryMin,
          max: cfg.secondaryMax,
        })
      : null;

    const res = cfg.resource;
    const gridHtml = cfg.grid ? buildGridMarkup(cfg.viewWidth, cfg.viewHeight, cfg.cols, cfg.rows) : '';
    const areaHtml =
      '<path class="v25-graph-area" d="' + primary.area +
      '" style="fill: var(--' + res + 'f); stroke: none"></path>';
    const lineHtml =
      '<path class="v25-graph-line" d="' + primary.line +
      '" style="fill: none; stroke: var(--' + res + '); stroke-width: 1.2" vector-effect="non-scaling-stroke"></path>';
    const line2Html = sec
      ? '<path class="v25-graph-line2" d="' + sec.line +
        '" style="fill: none; stroke: var(--' + cfg.secondaryResource +
        '); stroke-width: 1.2; stroke-dasharray: 3 2" vector-effect="non-scaling-stroke"></path>'
      : '';

    if (cfg.thumb) {
      return (
        '<svg class="v25-thumb" viewBox="0 0 ' + cfg.viewWidth + ' ' + cfg.viewHeight +
        '" preserveAspectRatio="none" aria-hidden="true" width="64" height="42" ' +
        'style="display: block; width: 64px; height: 42px; flex: none; border: 1px solid var(--' +
        res + '); background: var(--view); filter: var(--glow-filter); color: var(--' + res + ')">' +
        areaHtml + lineHtml + line2Html + '</svg>'
      );
    }

    const svg =
      '<svg viewBox="0 0 ' + cfg.viewWidth + ' ' + cfg.viewHeight +
      '" preserveAspectRatio="none" aria-hidden="true" ' +
      'style="display: block; width: 100%; height: ' + cfg.height + 'px; filter: var(--glow-filter); color: var(--' +
      res + ')">' + gridHtml + areaHtml + lineHtml + line2Html + '</svg>';
    const box =
      '<div class="v25-graph-box" style="border: 1px solid var(--' + res +
      '); background: var(--view)">' + svg + '</div>';
    if (cfg.mini) return box;

    const top = renderLabelRow(cfg.tl, cfg.tr);
    const bot = renderLabelRow(cfg.bl, cfg.br);
    return '<div class="v25-graph" style="display: flex; flex-direction: column; gap: 3px">' + top + box + bot + '</div>';
  }

  function createSvgEl(doc, tag) {
    return typeof doc.createElementNS === 'function' ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
  }

  function buildLabelRowDom(doc, left, right) {
    const row = doc.createElement('div');
    row.className = 'v25-gl';
    const lSpan = doc.createElement('span');
    lSpan.textContent = left;
    const rSpan = doc.createElement('span');
    rSpan.textContent = right;
    row.appendChild(lSpan);
    row.appendChild(rSpan);
    return { row, left: lSpan, right: rSpan };
  }

  function buildGraphDom(doc, cfg) {
    const res = cfg.resource;
    const svg = createSvgEl(doc, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + cfg.viewWidth + ' ' + cfg.viewHeight);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');

    if (cfg.thumb) {
      svg.setAttribute('class', 'v25-thumb');
      svg.setAttribute('width', '64');
      svg.setAttribute('height', '42');
      svg.setAttribute(
        'style',
        'display: block; width: 64px; height: 42px; flex: none; border: 1px solid var(--' +
          res + '); background: var(--view); filter: var(--glow-filter); color: var(--' + res + ')'
      );
    } else {
      svg.setAttribute(
        'style',
        'display: block; width: 100%; height: ' + cfg.height +
          'px; filter: var(--glow-filter); color: var(--' + res + ')'
      );
    }

    if (cfg.grid) {
      const specs = gridLineSpecs(cfg.viewWidth, cfg.viewHeight, cfg.cols, cfg.rows);
      for (let i = 0; i < specs.length; i += 1) {
        const s = specs[i];
        const gl = createSvgEl(doc, 'line');
        gl.setAttribute('x1', String(s.x1));
        gl.setAttribute('y1', String(s.y1));
        gl.setAttribute('x2', String(s.x2));
        gl.setAttribute('y2', String(s.y2));
        gl.setAttribute('style', 'stroke: var(--grid)');
        gl.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.appendChild(gl);
      }
    }

    let fill = 'var(--' + res + 'f)';
    if (!cfg.thumb) {
      gradients += 1;
      const id = 'v25-graph-fill-' + gradients;
      const gradient = createSvgEl(doc, 'linearGradient');
      const ends = { id, gradientUnits: 'userSpaceOnUse', x1: 0, y1: 0, x2: 0, y2: cfg.viewHeight };
      for (const key of Object.keys(ends)) gradient.setAttribute(key, String(ends[key]));
      for (const [offset, opacity] of [['0', '.42'], ['1', '.04']]) {
        const stop = createSvgEl(doc, 'stop');
        stop.setAttribute('offset', offset);
        stop.setAttribute('style', 'stop-color: var(--' + res + '); stop-opacity: ' + opacity);
        gradient.appendChild(stop);
      }
      svg.appendChild(gradient);
      fill = 'url(#' + id + ')';
    }
    const areaPath = createSvgEl(doc, 'path');
    areaPath.setAttribute('class', 'v25-graph-area');
    areaPath.setAttribute('d', '');
    areaPath.setAttribute('style', 'fill: ' + fill + '; stroke: none');
    svg.appendChild(areaPath);

    const linePath = createSvgEl(doc, 'path');
    linePath.setAttribute('class', 'v25-graph-line');
    linePath.setAttribute('d', '');
    linePath.setAttribute('style', 'fill: none; stroke: var(--' + res + '); stroke-width: ' + (cfg.thumb ? 1.2 : 1.8));
    linePath.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(linePath);

    let line2Path = null;
    if (cfg.secondaryResource) {
      line2Path = createSvgEl(doc, 'path');
      line2Path.setAttribute('class', 'v25-graph-line2');
      line2Path.setAttribute('d', '');
      line2Path.setAttribute(
        'style',
        'fill: none; stroke: var(--' + cfg.secondaryResource + '); stroke-width: 1.6; stroke-dasharray: 3 2'
      );
      line2Path.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.appendChild(line2Path);
    }

    if (cfg.thumb) {
      return { rootNode: svg, areaPath, linePath, line2Path, labels: null };
    }

    const box = doc.createElement('div');
    box.className = 'v25-graph-box';
    box.appendChild(svg);
    let axis = null;
    if (cfg.axis) {
      axis = ['hi', 'lo'].map((end) => {
        const el = doc.createElement('span');
        el.className = 'v25-graph-axis v25-graph-' + end;
        box.appendChild(el);
        return el;
      });
    }

    if (cfg.mini) {
      return { rootNode: box, box, axis, areaPath, linePath, line2Path, labels: null };
    }

    const wrap = doc.createElement('div');
    wrap.className = 'v25-graph';
    wrap.setAttribute('style', 'display: flex; flex-direction: column; gap: 3px');
    const labels = {};
    if (cfg.tl || cfg.tr) {
      const top = buildLabelRowDom(doc, cfg.tl, cfg.tr);
      labels.tl = top.left;
      labels.tr = top.right;
      wrap.appendChild(top.row);
    }
    wrap.appendChild(box);
    if (cfg.bl || cfg.br) {
      const bot = buildLabelRowDom(doc, cfg.bl, cfg.br);
      labels.bl = bot.left;
      labels.br = bot.right;
      wrap.appendChild(bot.row);
    }
    return { rootNode: wrap, box, axis, areaPath, linePath, line2Path, labels };
  }

  // Cursor line, dot and note. They are HTML because the drawing is stretched to its box, and they
  // are made on the first visit, so a chart nobody points at costs nothing. read() gives what is drawn now.
  function createCursor(doc, box, cfg, read) {
    let els = null;
    let at = null; // 0..1 across the chart, null while the pointer is away

    function build() {
      const make = (tag, cls) => {
        const el = doc.createElement(tag);
        el.className = cls;
        return el;
      };
      els = { line: make('div', 'v25-graph-cursor'), dot: make('div', 'v25-graph-dot'), tip: make('div', 'v25-graph-tip') };
      els.dot.style.background = 'var(--' + cfg.resource + ')';
      for (const el of Object.values(els)) box.appendChild(el);
    }

    function paint() {
      const { samples, second, min, max, unit, format } = read();
      const n = samples ? samples.length : 0;
      const show = at !== null && n > 1;
      if (!els) {
        if (!show) return;
        build();
      }
      els.line.hidden = !show;
      els.tip.hidden = !show;
      els.dot.hidden = true;
      if (!show) return;
      const i = Math.round(at * (n - 1));
      const ok = (v) => typeof v === 'number' && Number.isFinite(v);
      const left = round1((i / (n - 1)) * 100) + '%';
      els.line.style.left = left;
      if (ok(samples[i])) {
        els.dot.hidden = false;
        els.dot.style.left = left;
        els.dot.style.top = round1((1 - Math.max(0, Math.min(1, (samples[i] - min) / (max - min)))) * 100) + '%';
      }
      const text = (v) => (format ? format(v) : v.toFixed(Math.abs(v) >= 1000 ? 0 : 1));
      const pair = second ? [samples[i], second[i]] : [samples[i]];
      // the place says which series it is, so a missing one keeps its place
      const values = pair.some(ok) ? pair.map((v) => (ok(v) ? text(v) : '—')).join(' / ') : '';
      const noData = root && typeof root.t === 'function' ? root.t('chart.no_sample') : 'no data';
      // one sample per second, so the distance to the end is the age
      els.tip.textContent = (values ? values + (unit && !format ? ' ' + unit : '') : noData) + ' · ' + agoText(n - 1 - i);
      const width = box.getBoundingClientRect().width;
      els.tip.style.left = Math.min(width - els.tip.offsetWidth, Math.max(0, at * width - els.tip.offsetWidth / 2)) + 'px';
    }

    if (typeof box.addEventListener === 'function') {
      box.addEventListener('pointermove', (e) => {
        const rect = box.getBoundingClientRect();
        if (!rect.width) return;
        at = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        paint();
      });
      box.addEventListener('pointerleave', () => { at = null; paint(); });
    }
    return { follow() { if (at !== null) paint(); } };
  }

  function createGraphController(rootEl, opts) {
    if (!rootEl) throw new TypeError('createGraphController requires a root element');
    const o = opts || {};
    const cfg = normalizeGraphOpts(o);
    const doc = o.document || rootEl.ownerDocument || (typeof document !== 'undefined' ? document : null);

    let areaPath;
    let linePath;
    let line2Path = null;
    let labels = null;
    let axis = null;
    let cursor = null;
    let unit = o.unit || unitOf(o.tr);
    let shown = { min: cfg.min, max: finiteOr(cfg.max, 100) };

    if (doc && (typeof doc.createElementNS === 'function' || typeof doc.createElement === 'function')) {
      const built = buildGraphDom(doc, cfg);
      if (typeof rootEl.replaceChildren === 'function') {
        rootEl.replaceChildren(built.rootNode);
      } else {
        if (rootEl.children && Array.isArray(rootEl.children)) rootEl.children.length = 0;
        else if ('innerHTML' in rootEl) rootEl.innerHTML = '';
        rootEl.appendChild(built.rootNode);
      }
      areaPath = built.areaPath;
      linePath = built.linePath;
      line2Path = built.line2Path;
      labels = built.labels;
      axis = built.axis;
      if (built.box) cursor = createCursor(doc, built.box, cfg, () => ({ ...shown, unit, format: o.format }));
    } else if (typeof rootEl.querySelector === 'function') {
      rootEl.innerHTML = renderGraphSvg(o);
      areaPath = rootEl.querySelector('.v25-graph-area');
      linePath = rootEl.querySelector('.v25-graph-line');
      line2Path = cfg.secondaryResource ? rootEl.querySelector('.v25-graph-line2') : null;
    } else {
      throw new TypeError('createGraphController requires a DOM document or querySelector-capable root element');
    }

    const basePrimaryOpts = { width: cfg.viewWidth, height: cfg.viewHeight, min: cfg.min, max: cfg.max };
    const baseSecOpts = {
      width: cfg.viewWidth,
      height: cfg.viewHeight,
      min: cfg.secondaryMin,
      max: cfg.secondaryMax,
    };

    function update(primarySamples, secondarySamples, rangeOpts) {
      const pOpts = rangeOpts ? Object.assign({}, basePrimaryOpts, rangeOpts) : basePrimaryOpts;
      const primary = buildGraphPaths(primarySamples, pOpts);
      if (areaPath) areaPath.setAttribute('d', primary.area);
      if (linePath) linePath.setAttribute('d', primary.line);
      if (line2Path) {
        const sOpts = rangeOpts ? Object.assign({}, baseSecOpts, rangeOpts) : baseSecOpts;
        const sec = secondarySamples ? buildGraphPaths(secondarySamples, sOpts) : { line: '' };
        line2Path.setAttribute('d', sec.line);
      }
      shown = { samples: primarySamples, second: line2Path ? secondarySamples : null, min: pOpts.min, max: finiteOr(pOpts.max, 100) };
      if (axis) {
        axis[0].textContent = primary.count ? String(shown.max) : '';
        axis[1].textContent = primary.count ? String(shown.min) : '';
      }
      if (cursor) cursor.follow();
      return primary;
    }

    function setLabels(next) {
      if (!next) return;
      if (next.tr !== undefined && !o.unit) unit = unitOf(next.tr);
      if (!labels) return;
      if (labels.tl && next.tl !== undefined) labels.tl.textContent = String(next.tl);
      if (labels.tr && next.tr !== undefined) labels.tr.textContent = String(next.tr);
      if (labels.bl && next.bl !== undefined) labels.bl.textContent = String(next.bl);
      if (labels.br && next.br !== undefined) labels.br.textContent = String(next.br);
    }

    function destroy() {
      if (typeof rootEl.replaceChildren === 'function') rootEl.replaceChildren();
      else if ('innerHTML' in rootEl) rootEl.innerHTML = '';
      areaPath = null;
      linePath = null;
      line2Path = null;
      labels = null;
      axis = null;
      cursor = null;
    }

    if (o.samples !== undefined || o.secondarySamples !== undefined) {
      update(o.samples, o.secondarySamples);
    }

    return { root: rootEl, update, setLabels, destroy };
  }

  const api = {
    WINDOWS,
    createRingBuffer,
    buildGraphPaths,
    zoomRange,
    buildGridMarkup,
    renderGraphSvg,
    createGraphController,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25Graph = api;
})(typeof window !== 'undefined' ? window : null);
