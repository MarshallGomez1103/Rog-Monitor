'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { groupByTree, groupMembers } = require('../renderer/procs-groups.js');

const row = (pid, ppid, extra = {}) => ({ pid, ppid, uid: 1000, name: `app-${pid}`,
  cpu: 2, cpu_core: 8, rss_bytes: 1048576, last_cpu: 3, ...extra });

test('bosque estable, suma cada proceso una vez y conserva métricas propias', () => {
  const input = [row(30, 20), row(10, 1), row(20, 10), row(40, 999)];
  const saved = structuredClone(input);
  const groups = groupByTree(input);
  assert.deepEqual(groups.map((g) => g.pid), [10, 40]);
  assert.equal(groups[0].count, 3);
  assert.equal(groups[0].cpu, 6);
  assert.equal(groups[0].cpu_core, 24);
  assert.equal(groups[0].rss_bytes, 3145728);
  assert.equal(groups[0].mem_mb, 3);
  assert.equal(groups[0].own.cpu, 2);
  assert.equal(groups[0].last_cpu, 3);
  assert.deepEqual(groups[0].children[0].children.map((g) => g.pid), [30]);
  assert.deepEqual(groupMembers(groups, 10), [10, 20, 30]);
  assert.deepEqual(groupMembers(groups, 20), [20, 30]);
  assert.deepEqual(input, saved);
  assert.deepEqual(groupByTree([...input].reverse()), groups);
});

test('padre ausente, schema1 e identidad incompleta no inventan parentesco', () => {
  const groups = groupByTree([{ pid: 50, name: 'old', cpu: 0, mem_mb: 4 },
    row(60, undefined, { uid: undefined }), row(70, 999), row(80, 80)]);
  assert.deepEqual(groups.map((g) => g.pid), [50, 60, 70, 80]);
  assert.equal(groups[0].uid, null);
  assert.equal(groups[0].ppid, null);
  assert.equal(groups[0].cpu_core, null);
  assert.equal(groups[0].rss_bytes, null);
  assert.equal(groups[0].mem_mb, 4);
  assert.deepEqual(groupMembers(groups, 999), []);
});

test('no mezcla dueños conocidos distintos ni absorbe apps bajo PID1', () => {
  const groups = groupByTree([row(1, 0, { uid: 0 }), row(10, 1), row(11, 10, { uid: 0 }), row(12, 11)]);
  assert.deepEqual(groups.map((g) => g.pid), [1, 10, 11, 12]);
  assert.ok(groups.every((g) => g.count === 1));
});

test('UID desconocido permite mostrar PPID sin conceder autoridad de terminación', () => {
  const groups = groupByTree([row(10, 1, { uid: undefined }), row(11, 10)]);
  assert.equal(groups[0].uid, null);
  assert.deepEqual(groupMembers(groups, 10), [10, 11]);
  assert.equal(groups[0].starttime, undefined);
});

test('rompe ciclos por PID menor y conserva todos los procesos una vez', () => {
  const rows = [row(20, 30), row(30, 10), row(10, 20), row(40, 30)];
  const groups = groupByTree(rows);
  assert.deepEqual(groups.map((g) => g.pid), [10]);
  assert.deepEqual(groupMembers(groups, 10), [10, 20, 30, 40]);
  assert.equal(groups[0].count, 4);
  assert.equal(groups[0].cpu, 8);
  assert.deepEqual(groupByTree([...rows].reverse()), groups);
});

test('PID duplicado e hilos TGID no duplican CPU ni RSS del proceso', () => {
  const parent = row(10, 1);
  const groups = groupByTree([parent, { ...parent }, row(11, 10), row(12, 10, { tgid: 10 })]);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[0].cpu, 4);
  assert.equal(groups[0].rss_bytes, 2097152);
  assert.deepEqual(groupMembers(groups, 10), [10, 11]);
});

test('métricas parciales no pasan por cero, cero auténtico permanece', () => {
  const [group] = groupByTree([row(10, 1, { cpu: 0, cpu_core: 0, rss_bytes: 0 }),
    row(11, 10, { cpu: null, cpu_core: NaN, rss_bytes: Infinity, mem_mb: 2 })]);
  assert.equal(group.cpu, null);
  assert.equal(group.cpu_core, null);
  assert.equal(group.rss_bytes, null);
  assert.equal(group.mem_mb, 2);
  assert.deepEqual(group.own, { cpu: 0, cpu_core: 0, rss_bytes: 0, mem_mb: 0 });
});

test('rechaza métricas negativas/coerciones y bytes imprecisos', () => {
  const [group] = groupByTree([row(10, 1, { cpu: '2', cpu_core: -1,
    rss_bytes: Number.MAX_SAFE_INTEGER + 1, mem_mb: false })]);
  assert.equal(group.cpu, null);
  assert.equal(group.cpu_core, null);
  assert.equal(group.rss_bytes, null);
  assert.equal(group.mem_mb, null);
  assert.equal(groupByTree([row(10, 1, { rss_bytes: Number.MAX_SAFE_INTEGER }), row(11, 10)])[0].rss_bytes, null);
});

test('entrada inválida no crea nodos y nombre usa comm/exe/PID sin controles', () => {
  assert.deepEqual(groupByTree(null), []);
  assert.deepEqual(groupByTree([null, {}, { pid: true }, { pid: -1 }, { pid: '12abc' }]), []);
  const groups = groupByTree([row(10, 1, { name: '', comm: 'a\u202eb' }),
    row(20, 1, { name: '', comm: '', exe: '/usr/bin/editor' }),
    row(30, 1, { name: null }), row(40, 1, { last_cpu: -1 })]);
  assert.deepEqual(groups.map((g) => g.name), ['ab', 'editor', '30', 'app-40']);
  assert.equal(groups[3].last_cpu, null);
  assert.equal(groupByTree([row(90, 1, { name: null, exe: 123 })])[0].name, '90');
});

test('subárbol acepta bosque vacío o PID inválido sin modificarlo', () => {
  assert.deepEqual(groupMembers(null, 10), []);
  assert.deepEqual(groupMembers([], 10), []);
  assert.deepEqual(groupMembers(groupByTree([row(10, 1)]), '10abc'), []);
});

test('613 procesos y cadena profunda se agregan sin recursión ni doble conteo', () => {
  const tree = groupByTree(Array.from({ length: 613 }, (_, i) => row(i + 10, i ? 10 : 1)));
  assert.equal(tree[0].count, 613);
  assert.equal(tree[0].children.length, 612);
  assert.equal(tree[0].cpu_core, 4904);
  const chain = groupByTree(Array.from({ length: 10000 }, (_, i) => row(i + 10, i ? i + 9 : 1)));
  assert.equal(chain[0].count, 10000);
  assert.equal(chain[0].cpu, 20000);
  assert.equal(groupMembers(chain, 10).length, 10000);
});

test('script clásico exporta RogProcsGroups sin Node ni DOM', () => {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../renderer/procs-groups.js'), 'utf8'), context);
  assert.equal(typeof context.window.RogProcsGroups.groupByTree, 'function');
  assert.equal(context.window.RogProcsGroups.groupByTree([]).length, 0);
});
