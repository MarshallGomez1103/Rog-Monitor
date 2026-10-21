'use strict';
// Reconstruye snapshots schema:1 para todos los consumidores existentes.
// Un delta perdido invalida la secuencia hasta el siguiente snapshot periódico.
const MAX_SERIES = 128;
const MAX_POINTS = 86400;
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const seriesId = (id) => /^[a-z][a-z0-9_]{0,63}$/.test(id) && !['constructor', 'prototype'].includes(id);
const points = (v) => Array.isArray(v) && v.length <= MAX_POINTS && v.every(x => x === null || typeof x === 'number' && Number.isFinite(x));
const validSeries = (s) => object(s) && Object.keys(s).length <= MAX_SERIES && Object.entries(s).every(([k, v]) => seriesId(k) && points(v));
const validData = (d) => object(d) && d.schema === 1 && (d.ts === undefined || typeof d.ts === 'number' && Number.isFinite(d.ts) && d.ts >= 0);

function createTelemetryDecoder() {
  let current = null, stream = null, seq = -1, synced = false;
  function invalidate() { synced = false; }
  function accept(message) {
    const fail = () => { invalidate(); return null; };
    if (!object(message)) return fail();
    if (message.schema === undefined || message.schema === 1) {
      current = null; stream = null; seq = -1; synced = false;
      return structuredClone(message);
    }
    if (message.schema !== 2 || !['snapshot', 'delta'].includes(message.type)) return null;
    const m = message;
    if (typeof m.stream !== 'string' || !m.stream || m.stream.length > 128 || !Number.isSafeInteger(m.seq) || m.seq < 0 || !validData(m.data)) return fail();
    if (m.type === 'snapshot') {
      if (!validSeries(m.data.series) || m.stream === stream && m.seq <= seq) return fail();
      current = structuredClone(m.data);
    } else {
      if (!synced || m.stream !== stream || m.seq !== seq + 1 || 'series' in m.data || !object(m.series) || Object.keys(m.series).length > MAX_SERIES) return fail();
      const series = structuredClone(current.series);
      for (const [id, op] of Object.entries(m.series)) {
        if (!seriesId(id) || !object(op)) return fail();
        const keys = Object.keys(op).sort().join(',');
        if (keys === 'remove' && op.remove === true) delete series[id];
        else if (keys === 'replace' && points(op.replace)) series[id] = structuredClone(op.replace);
        else if (keys === 'append,drop' && Number.isSafeInteger(op.drop) && op.drop >= 0 && points(op.append) && Array.isArray(series[id]) && op.drop <= series[id].length) {
          series[id] = series[id].slice(op.drop).concat(op.append);
        } else return fail();
      }
      if (!validSeries(series)) return fail();
      current = {...structuredClone(m.data), series};
    }
    stream = m.stream; seq = m.seq; synced = true;
    return structuredClone(current);
  }
  return {accept, invalidate};
}

module.exports = {MAX_SERIES, MAX_POINTS, createTelemetryDecoder};
