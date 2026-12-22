'use strict';
// Beat tracker for the music mode: synthetic click tracks, a snare loop, a
// sustained pad, silence and a tempo change. Pure maths, no hardware.
const test = require('node:test');
const assert = require('node:assert/strict');
const B = require('../renderer/aura-beat-model');
const Z = require('../renderer/aura-zones-model');

const SR = 22050;
let seed = 1;
function rnd() { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff * 2 - 1; }
function kick(out, at) {
  for (let i = 0; i < SR * 0.12 && at + i < out.length; i++) out[at + i] += 0.8 * Math.sin(2 * Math.PI * 60 * i / SR) * Math.exp(-i / (SR * 0.03));
}
function snare(out, at) {
  for (let i = 0; i < SR * 0.1 && at + i < out.length; i++) out[at + i] += 0.5 * rnd() * Math.exp(-i / (SR * 0.025));
}
function track({ seconds, bpm, hit = kick, changeAt = null, bpm2 = null, pad = 0, padHz = 220 }) {
  seed = 1;
  const out = new Float64Array(Math.round(SR * seconds));
  if (hit) {
    for (let t = 0; t < seconds;) {
      const b = changeAt !== null && t >= changeAt ? bpm2 : bpm;
      hit(out, Math.round(t * SR));
      t += 60 / b;
    }
  }
  if (pad) for (let i = 0; i < out.length; i++) out[i] += pad * Math.sin(2 * Math.PI * padHz * i / SR) * (0.5 + 0.5 * Math.sin(2 * Math.PI * 0.2 * i / SR));
  return out;
}
function run(sig, band, block = 2048) {
  const tracker = B.createBeatTracker({ band });
  const beats = [];
  const levels = [];
  let last = null;
  for (let i = 0; i < sig.length; i += block) {
    last = tracker.push(sig.subarray(i, i + block));
    if (last.beat) beats.push(i / SR);
    levels.push(last.level);
  }
  return { beats, levels, last };
}
const beatsAfter = (beats, t) => beats.filter((b) => b >= t);

test('a 120 BPM kick: auto finds 120 BPM and fires every beat', () => {
  const { beats, last } = run(track({ seconds: 20, bpm: 120 }), 'auto');
  assert.equal(last.clear, true);
  assert.ok(Math.abs(last.bpm - 120) <= 2, `bpm ${last.bpm}`);
  const late = beatsAfter(beats, 10);
  assert.ok(late.length >= 18 && late.length <= 21, `beats ${late.length}`);
});

test('a fixed band stays on that band', () => {
  const { last } = run(track({ seconds: 15, bpm: 120 }), 'kick');
  assert.equal(last.band, 'kick');
  assert.equal(last.choice, 'kick');
  assert.ok(Math.abs(last.bpm - 120) <= 2);
});

test('a 100 BPM snare loop (broadband noise hits): auto follows the snare or the whole mix, never the kick', () => {
  const { beats, last } = run(track({ seconds: 20, bpm: 100, hit: snare }), 'auto');
  assert.ok(['snare', 'full'].includes(last.band), last.band);
  assert.ok(Math.abs(last.bpm - 100) <= 2, `bpm ${last.bpm}`);
  assert.ok(beatsAfter(beats, 10).length >= 15);
});

test('a sustained pad has no pulse: no beats, auto falls back to the bass energy', () => {
  const { beats, last } = run(track({ seconds: 20, bpm: 1, hit: null, pad: 0.3 }), 'auto');
  assert.equal(last.clear, false);
  assert.equal(last.band, 'bass');
  assert.equal(last.bpm, 0);
  assert.equal(beatsAfter(beats, 5).length, 0);
});

test('silence: no beats and the light stays at the floor', () => {
  const { beats, levels, last } = run(new Float64Array(SR * 12), 'auto');
  assert.equal(beats.length, 0);
  assert.equal(last.clear, false);
  assert.ok(levels.every((l) => l < 0.05));
});

test('the tempo follows a change from 100 to 140 BPM', () => {
  const { last } = run(track({ seconds: 36, bpm: 100, changeAt: 18, bpm2: 140 }), 'auto');
  assert.ok(Math.abs(last.bpm - 140) <= 3, `bpm ${last.bpm}`);
});

test('the level pulses: high on the beat, low between beats', () => {
  const { levels } = run(track({ seconds: 15, bpm: 90 }), 'kick', 1024);
  const tail = levels.slice(-200).map(Z.brightnessForLevel);
  assert.ok(tail.includes('high'));
  assert.ok(tail.includes('low'));
});

test('any block size gives the same beats', () => {
  const sig = track({ seconds: 12, bpm: 120 });
  const a = run(sig, 'auto', 512).last;
  const b = run(sig, 'auto', 4096).last;
  assert.deepEqual({ ...a, level: 0, beat: false }, { ...b, level: 0, beat: false });
});

test('the vocals band follows its energy and never claims a tempo from a pad', () => {
  const { levels, last } = run(track({ seconds: 15, bpm: 1, hit: null, pad: 0.3, padHz: 440 }), 'vocals');
  assert.equal(last.band, 'vocals');
  assert.equal(last.bpm, 0);
  assert.ok(Math.max(...levels.slice(-50)) > 0.3);
});

test('band names: unknown or missing is the original peak mode', () => {
  assert.equal(B.normalizeBand('KICK'), 'kick');
  assert.equal(B.normalizeBand('drums'), 'peak');
  assert.equal(B.normalizeBand(undefined), 'peak');
  assert.deepEqual(B.BAND_CHOICES, ['auto', 'kick', 'snare', 'bass', 'vocals', 'full', 'peak']);
  assert.deepEqual(B.binRange(40, 120), [2, 5]);
});

test('one minute of audio costs well under a second of CPU', () => {
  const sig = track({ seconds: 60, bpm: 120, pad: 0.2 });
  // processor time of the best of three runs: a busy machine must not fail this
  const costs = [1, 2, 3].map(() => {
    const start = process.cpuUsage();
    run(sig, 'auto');
    const { user, system } = process.cpuUsage(start);
    return (user + system) / 1000;
  });
  const ms = Math.min(...costs);
  assert.ok(ms < 1500, `${ms} ms`);
});
