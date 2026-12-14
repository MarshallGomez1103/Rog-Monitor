// Generates json-parse-cases.json: for each input (bytes, as hex), what
// `JSON.stringify(JSON.parse(buffer.toString('utf-8')))` gives in V8 (and with indent 2 when it is
// short), or that JSON.parse throws. js::parse_exact + js::stringify must give the same text.
// Run: node tests/gen-json-cases.js > tests/json-parse-cases.json
'use strict';

const inputs = [];
const add = (s) => inputs.push(Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf-8'));
const nest = (n, open, close) => open.repeat(n) + '1' + close.repeat(n);

// numbers: range, rounding, layout
[
  '1e400', '-1e400', '[1e400,-1e999,1e-400,-0,0,-0.0,1E+2,1e-7,1e21,1e20]', '12345678901234567',
  '0.1234567890123456789', '9007199254740993', '[0.1,0.2,0.30000000000000004,123e-20,5e-324,2e-324]',
  '1.7976931348623157e308', '1.7976931348623159e308', '[4.9406564584124654e-324,2.4703282292062328e-324]',
  '{"max":1e400,"min":-1e400,"cap":6100.0}', '-1e400',
].forEach(add);
let x = 12345;
const r = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
const nums = [];
for (let i = 0; i < 400; i++) {
  let d = String(1 + (r() % 9));
  const len = 1 + (r() % 22);
  for (let k = 0; k < len; k++) d += String(r() % 10);
  const dot = r() % (d.length + 1);
  const m = dot < d.length && r() % 2 ? d.slice(0, dot) + '.' + (d.slice(dot) || '0') : d;
  const e = r() % 3 ? '' : `e${r() % 2 ? '-' : ''}${r() % 330}`;
  nums.push((r() % 4 ? '' : '-') + m.replace(/^\./, '0.') + e);
}
add('[' + nums.join(',') + ']');
// strings
[
  '"\\ud800"', '"\\udc00\\ud800x"', '"\\ud83d\\ude00"', '"\\uD83D\\uDE00"', '"\\udbff\\udfff"', '"\u{10FFFF}"',
  '"\u{10FFFF}\\ud800\u{10FFFF}\u{10FFFF}"', '{"\\ud800":"\\udfff","k\\u0000":"\\b\\f\\n\\r\\t\\/\\\\\\""}',
  '"\\u001f\\u007f\\u2028\\u2029"', '"\u{10F000}\u{10F7FF}"', '"\\x"', '"\\u12"', '"\\uGGGG"', '"\\u+123"', '"a\tb"',
  '"unterminated', '"\\', '"\\ud800\\u"',
].forEach(add);
// grammar
[
  '01', '1.', '.5', '+1', '-', '-a', '[1,]', '{"a":1,}', '[1 2]', ' \t\n\r[1] \n', ' [1]', '﻿{}', '', '   ',
  'nul', 'truex', '[]x', '{"a" 1}', '{"a":1,"b":2,"a":3}', '{"__proto__":{"x":1},"constructor":2}',
  '{"b":1,"2":2,"1":3,"01":4,"4294967295":5,"4294967294":6}', '{"a":[],"b":{},"c":[{}]}', 'null', '0', '""', 'false',
  '[true,false,null]', '{,}', '[,]', '{"a":}', '{"a"}', '{1:2}', "{'a':1}", '[1]]', '[[1]', '1 2', 'NaN', 'Infinity',
  '[1e]', '[1e+]', '[-01]', '[00]', '[0.e1]', '[1.5e3]',
].forEach(add);
// UTF-8 the way Node decodes it (bad bytes become U+FFFD)
add(Buffer.from([0x22, 0xff, 0x22]));
add(Buffer.from([0x22, 0xe2, 0x82, 0x22]));
add(Buffer.from([0x22, 0xed, 0xa0, 0x80, 0x22]));
add(Buffer.from([0x22, 0xf4, 0x90, 0x80, 0x80, 0x22]));
add(Buffer.from([0x5b, 0xc0, 0x80, 0x5d]));
// nesting: built up to js::MAX_DEPTH (512) levels; deeper is valid JSON that js::parse_exact
// reports as TooDeep (and checks to the end: a syntax error far down still throws)
const MAX = 512;
for (const n of [128, 129, 300, MAX - 1, MAX]) { add(nest(n, '[', ']')); add(nest(n, '{"a":', '}')); }
for (const n of [MAX + 1, 2500]) { add(nest(n, '[', ']')); add(nest(n, '{"a":', '}')); }
add('['.repeat(MAX) + '[]' + ']'.repeat(MAX));
add('['.repeat(MAX - 1) + '[]' + ']'.repeat(MAX - 1));
add('['.repeat(MAX + 1) + ']'.repeat(MAX));
add('['.repeat(3000) + '1,' + ']'.repeat(3000));
add('['.repeat(3000) + '{"a":1,"b"}' + ']'.repeat(3000));

const cases = inputs.map((b) => {
  const c = { hex: b.toString('hex') };
  let v;
  try { v = JSON.parse(b.toString('utf-8')); } catch (_) { c.throws = true; return c; }
  try {
    c.compact = JSON.stringify(v);
    const pretty = JSON.stringify(v, null, 2);
    if (pretty.length < 20000) c.pretty = pretty;
  } catch (e) { c.stringify = String(e.message); }
  let depth = 0;
  for (let d = 0, i = 0, s = b.toString('utf-8'), q = false; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '\\') i++; else if (ch === '"') q = false; continue; }
    if (ch === '"') q = true; else if (ch === '[' || ch === '{') depth = Math.max(depth, ++d); else if (ch === ']' || ch === '}') d--;
  }
  c.depth = depth;
  return c;
});
process.stdout.write(JSON.stringify(cases) + '\n');
