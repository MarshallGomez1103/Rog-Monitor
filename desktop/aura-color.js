'use strict';

function hexToRgb(hex) {
  const clean = String(hex || 'ff5500').replace('#', '');
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0,
  };
}

function rgbToHex({ r, g, b }) {
  return [r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function brighten(hex, factor) {
  const base = hexToRgb(hex);
  const mixed = {
    r: lerp(base.r, 255, factor),
    g: lerp(base.g, 255, factor * 0.55),
    b: lerp(base.b, 255, factor * 0.2),
  };
  return rgbToHex(mixed);
}

module.exports = { hexToRgb, rgbToHex, lerp, brighten };
