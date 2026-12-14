/* Árbol de procesos por PPID. cpu_core es % (100 = un núcleo); last_cpu es un ID.
 * RSS suma páginas residentes por proceso, no memoria física única ni PSS.
 * La primera fila por PID prevalece; los hilos TGID != PID no se suman otra vez.
 * Este modelo de presentación no concede permisos para terminar procesos. */
(function (root) {
  'use strict';

  const integer = (value) => Number.isSafeInteger(value) && value >= 0;
  const metric = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const clean = (value) => typeof value === 'string'
    ? value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 256) : '';
  function pidNumber(value) {
    if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) value = Number(value);
    return integer(value) && value > 0 && value <= 0x7fffffff ? value : null;
  }

  function groupByTree(rows) {
    if (!Array.isArray(rows)) return [];
    const nodes = new Map();
    for (const row of rows) {
      const pid = pidNumber(row?.pid);
      if (pid === null || nodes.has(pid) || (row.tgid != null && pidNumber(row.tgid) !== pid)) continue;
      const rss = integer(row.rss_bytes) ? row.rss_bytes : null;
      const own = { cpu: metric(row.cpu), cpu_core: metric(row.cpu_core), rss_bytes: rss,
        mem_mb: rss === null ? metric(row.mem_mb) : rss / 1048576 };
      nodes.set(pid, { pid, ppid: integer(row.ppid) ? row.ppid : null,
        uid: integer(row.uid) ? row.uid : null,
        name: clean(row.name) || clean(row.comm)
          || clean(typeof row.exe === 'string' ? row.exe.split('/').pop() : '') || String(pid),
        last_cpu: integer(row.last_cpu) ? row.last_cpu : null,
        own, ...own, count: 1, children: [] });
    }
    const sorted = [...nodes.values()].sort((a, b) => a.pid - b.pid);
    const parents = new Map(sorted.map((node) => {
      const parent = nodes.get(node.ppid);
      const sameOwner = parent && (node.uid === null || parent.uid === null || node.uid === parent.uid);
      return [node.pid, parent && parent.pid > 1 && parent.pid !== node.pid && sameOwner ? parent.pid : null];
    }));
    const done = new Set();
    for (const node of sorted) {
      const route = [], positions = new Map();
      let pid = node.pid;
      while (pid !== null && !done.has(pid)) {
        if (positions.has(pid)) {
          const cycle = route.slice(positions.get(pid));
          parents.set(cycle.reduce((a, b) => Math.min(a, b)), null);
          break;
        }
        positions.set(pid, route.length);
        route.push(pid);
        pid = parents.get(pid);
      }
      for (const seen of route) done.add(seen);
    }
    const roots = [];
    for (const node of sorted) {
      const parent = nodes.get(parents.get(node.pid));
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    const order = [], stack = [...roots];
    while (stack.length) {
      const node = stack.pop();
      order.push(node);
      for (const child of node.children) stack.push(child);
    }
    for (let index = order.length - 1; index >= 0; index--) {
      const node = order[index];
      for (const child of node.children) node.count += child.count;
      for (const key of ['cpu', 'cpu_core', 'rss_bytes', 'mem_mb']) {
        const sum = node.children.reduce((total, child) =>
          total === null || child[key] === null ? null : total + child[key], node.own[key]);
        node[key] = key === 'rss_bytes' ? (integer(sum) ? sum : null) : metric(sum);
      }
    }
    return roots;
  }

  function groupMembers(roots, value) {
    const pid = pidNumber(value);
    if (!Array.isArray(roots) || pid === null) return [];
    const stack = [...roots], seen = new Set();
    while (stack.length) {
      const node = stack.pop();
      if (!node || seen.has(node)) continue;
      seen.add(node);
      if (node.pid === pid) {
        const members = new Set(), todo = [node], visited = new Set();
        while (todo.length) {
          const current = todo.pop();
          if (!current || visited.has(current)) continue;
          visited.add(current);
          if (pidNumber(current.pid) !== null) members.add(current.pid);
          for (const child of current.children || []) todo.push(child);
        }
        return [...members].sort((a, b) => a - b);
      }
      for (const child of node.children || []) stack.push(child);
    }
    return [];
  }

  const api = { groupByTree, groupMembers };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogProcsGroups = api;
})(typeof window !== 'undefined' ? window : null);
