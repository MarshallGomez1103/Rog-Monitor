// Generates v8-sort-cases.json: what V8's Array.prototype.sort does with the comparator of the
// fan-benchmark handler (`(a, b) => b[0] - a[0]`, NaN when a PWM is NaN or both are Infinity)
// and with a comparator that answers at random (-1, 0, 1 or NaN, from a seeded xorshift32 that
// the Rust test replays call by call). fans::v8_sort must give exactly these orders.
// Run: node tests/gen-v8-sort-cases.js > tests/v8-sort-cases.json
'use strict';

function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x;
  };
}

const enc = (v) => (Number.isFinite(v) ? v : String(v));
const sizes = [];
for (let n = 0; n <= 100; n++) sizes.push(n);
sizes.push(127, 128, 129, 200, 256, 300, 511, 700);

const cases = [];
let seed = 1;
for (const n of sizes) {
  for (const shape of ['random', 'nan', 'runs', 'dups']) {
    const r = rng(seed++);
    const pwms = [];
    for (let i = 0; i < n; i++) {
      const k = r() % 100;
      if (shape === 'nan') pwms.push(k < 25 ? NaN : k < 30 ? Infinity : k < 33 ? -Infinity : r() % 40);
      else if (shape === 'runs') pwms.push(Math.floor(i / 9) % 2 ? i * 3 + (k < 4 ? NaN : 0) : 1000 - i);
      else if (shape === 'dups') pwms.push(k < 6 ? NaN : r() % 5);
      else pwms.push(r() % 256);
    }
    const arr = pwms.map((p, i) => [p, i]);
    arr.sort((a, b) => b[0] - a[0]);
    cases.push({ kind: 'pwm', pwms: pwms.map(enc), order: arr.map((p) => p[1]) });
  }
  // a comparator that is no order at all: answers replayed from the seed
  const cseed = 1000 + seed++;
  const r = rng(cseed);
  const answers = [-1, 0, 1, NaN];
  const ids = Array.from({ length: n }, (_, i) => i);
  ids.sort(() => answers[r() % 4]);
  cases.push({ kind: 'random', n, seed: cseed, order: ids });
}
process.stdout.write(JSON.stringify(cases) + '\n');
