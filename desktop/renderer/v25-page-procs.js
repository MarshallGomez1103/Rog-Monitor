/*
 * v25 Processes page: flat list or parent tree, search, sort and End process.
 * The full list is asked for only while the page is on screen.
 * Classic IIFE exposing window.RogV25PageProcs and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const DASH = '—';
  const REFRESH_MS = 3000;
  const MAX_INDENT = 8;
  const GRID = 'display:grid;grid-template-columns:minmax(0,1fr) 64px minmax(0,110px) 72px 96px;gap:10px;align-items:center';
  // [column, sort key, right aligned]; a null sort key cannot be sorted
  const COLUMNS = [['name', 'name'], ['pid', 'pid', true], ['user', null], ['cpu', 'cpu', true], ['mem', 'mem_mb', true]];
  const HEADINGS = { name: 'procspage.name', user: 'procspage.user', cpu: 'procs.col_cpu', mem: 'v25.page.mem' };

  const TEXT = {
    'procspage.view': { en: 'View', es: 'Vista', fr: 'Affichage', it: 'Vista', pt: 'Vista', zh: '视图', ja: '表示', ko: '보기' },
    'procspage.tree': { en: 'Tree', es: 'Árbol', fr: 'Arborescence', it: 'Albero', pt: 'Árvore', zh: '树状', ja: 'ツリー', ko: '트리' },
    'procspage.name': { en: 'Name', es: 'Nombre', fr: 'Nom', it: 'Nome', pt: 'Nome', zh: '名称', ja: '名前', ko: '이름' },
    'procspage.user': { en: 'User', es: 'Usuario', fr: 'Utilisateur', it: 'Utente', pt: 'Utilizador', zh: '用户', ja: 'ユーザー', ko: '사용자' },
    'procspage.end': {
      en: 'End process', es: 'Finalizar proceso', fr: 'Arrêter le processus', it: 'Termina processo',
      pt: 'Terminar processo', zh: '结束进程', ja: 'プロセスを終了', ko: '프로세스 종료',
    },
    'procspage.loading': {
      en: 'Reading processes…', es: 'Leyendo procesos…', fr: 'Lecture des processus…', it: 'Lettura dei processi…',
      pt: 'A ler os processos…', zh: '正在读取进程…', ja: 'プロセスを読み込み中…', ko: '프로세스를 읽는 중…',
    },
    'procspage.no_match': {
      en: 'No match', es: 'Sin coincidencias', fr: 'Aucune correspondance', it: 'Nessuna corrispondenza',
      pt: 'Sem correspondências', zh: '无匹配项', ja: '一致なし', ko: '일치 항목 없음',
    },
    'procspage.none': {
      en: 'No processes found', es: 'No se encontraron procesos', fr: 'Aucun processus trouvé', it: 'Nessun processo trovato',
      pt: 'Nenhum processo encontrado', zh: '未找到进程', ja: 'プロセスがありません', ko: '프로세스가 없습니다',
    },
    'procspage.flat': {
      en: 'Parent processes are unknown, so this is a flat list.',
      es: 'No se conocen los procesos padre, así que esta es una lista simple.',
      fr: 'Les processus parents sont inconnus : voici une liste simple.',
      it: 'I processi padre sono sconosciuti, quindi questo è un elenco semplice.',
      pt: 'Os processos pai são desconhecidos, por isso esta é uma lista simples.',
      zh: '无法获知父进程，因此以普通列表显示。',
      ja: '親プロセスが不明なため、通常の一覧を表示しています。',
      ko: '상위 프로세스를 알 수 없어 일반 목록으로 표시합니다.',
    },
    'procspage.error': {
      en: 'The process list could not be read. Try again in a few seconds.',
      es: 'No se pudo leer la lista de procesos. Vuelve a intentarlo en unos segundos.',
      fr: 'Impossible de lire la liste des processus. Réessayez dans quelques secondes.',
      it: 'Impossibile leggere l’elenco dei processi. Riprova tra qualche secondo.',
      pt: 'Não foi possível ler a lista de processos. Tente novamente daqui a alguns segundos.',
      zh: '无法读取进程列表。请几秒后重试。',
      ja: 'プロセス一覧を読み込めませんでした。数秒後にもう一度お試しください。',
      ko: '프로세스 목록을 읽지 못했습니다. 잠시 후 다시 시도하세요.',
    },
    'procspage.stale': {
      en: 'The process list could not be updated. These are the last values read.',
      es: 'No se pudo actualizar la lista de procesos. Estos son los últimos valores leídos.',
      fr: 'Impossible d’actualiser la liste des processus. Voici les dernières valeurs lues.',
      it: 'Impossibile aggiornare l’elenco dei processi. Questi sono gli ultimi valori letti.',
      pt: 'Não foi possível atualizar a lista de processos. Estes são os últimos valores lidos.',
      zh: '无法更新进程列表。以下是最后一次读取的数值。',
      ja: 'プロセス一覧を更新できませんでした。最後に読み込んだ値を表示しています。',
      ko: '프로세스 목록을 업데이트하지 못했습니다. 마지막으로 읽은 값입니다.',
    },
    'procspage.retry': {
      en: 'Try again', es: 'Reintentar', fr: 'Réessayer', it: 'Riprova',
      pt: 'Tentar novamente', zh: '重试', ja: '再試行', ko: '다시 시도',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  function numOrNull(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  function strOrNull(v) {
    return typeof v === 'string' && v ? v : null;
  }

  function extractProcsModel(data) {
    const list = data && Array.isArray(data.procs) ? data.procs : [];
    const byPid = new Map();
    for (const p of list) {
      if (!p || !Number.isInteger(p.pid) || byPid.has(p.pid)) continue;
      byPid.set(p.pid, {
        pid: p.pid,
        name: strOrNull(p.name),
        cpu: numOrNull(p.cpu),
        mem_mb: numOrNull(p.mem_mb),
        user: strOrNull(p.user),
        ppid: Number.isInteger(p.ppid) ? p.ppid : null,
        uid: Number.isInteger(p.uid) ? p.uid : null, // groupByTree nests only within one owner
        starttime: numOrNull(p.starttime),
      });
    }
    const rows = [...byPid.values()];
    return { rows, hasTree: rows.some((r) => r.ppid !== null) };
  }

  const cellText = {
    name: (r) => r.name ?? DASH,
    pid: (r) => String(r.pid),
    user: (r) => r.user ?? DASH,
    cpu: (r) => (r.cpu === null ? DASH : `${r.cpu.toFixed(1)} %`),
    mem: (r) => (r.mem_mb === null ? DASH : `${Math.round(r.mem_mb)} MiB`),
  };

  // a reused PID is another process: the start time (or else the name) tells them apart
  const identity = (r) => r.starttime ?? r.name;

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function setAttr(el, name, value) {
    if (value === null) el.removeAttribute(name);
    else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  }

  function createProcsPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || root;
    const container = opts.container || (doc && doc.getElementById('page-procs'));
    if (!container) throw new TypeError('createProcsPage requires a container element');
    const Table = (root && root.RogProcsTable) || require('./procs-table.js');
    const t = opts.t || (win && win.t) || ((key) => key);
    const rog = opts.rog || (win && win.rog);
    const now = () => (win && win.performance ? win.performance.now() : Date.now());

    let model = extractProcsModel(null);
    let loaded = false;
    let failed = false;
    let pending = false;
    let askedAt = -Infinity;
    let destroyed = false;
    let ending = false;
    let view = 'list';
    let query = '';
    let sort = Table.createSortState('cpu', 'desc');
    let selected = null; // { pid, id }
    let stopPid = null; // the one row reachable with Tab
    let shown = new Set();
    const rowEls = new Map(); // pid -> { el, cells }

    // every text is written with textContent by render(), so the markup holds no strings
    container.innerHTML = '<header class="v25-page-head"><h1 class="v25-page-title" data-v25-procs="title"></h1></header>'
      + '<section class="v25-card">'
      + '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">'
      + '<div class="v25-segs" role="group" data-v25-procs="views">'
      + '<button type="button" class="v25-seg" data-v25-procs-view="list" data-i18n="v25.page.procs"></button>'
      + '<button type="button" class="v25-seg" data-v25-procs-view="tree" data-i18n="procspage.tree"></button>'
      + '</div>'
      + '<input type="search" class="v25-btn" data-v25-procs="search" autocomplete="off" spellcheck="false"'
      + ' style="flex:1;min-width:180px;height:36px;cursor:text;font-weight:400">'
      + '<button type="button" class="v25-btn dang" data-v25-procs="end" data-i18n="procspage.end" style="height:36px" disabled></button>'
      + '</div>'
      + '<div data-v25-procs="alert" hidden>'
      + '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">'
      + '<span role="alert" data-v25-procs="error"></span>'
      + '<button type="button" class="v25-btn" data-v25-procs="retry" data-i18n="procspage.retry"></button>'
      + '</div></div>'
      + '<div class="v25-lb" role="status" data-v25-procs="note" hidden></div>'
      + '<div data-v25-procs="table" hidden>'
      // its own scroll, so search and End process stay in reach on a long list
      // no scroll anchoring: a re-sort must not carry the view along with a row that moved
      + '<div role="grid" data-v25-procs="grid" style="max-height:calc(100vh - 250px);min-height:200px;overflow:auto;overflow-anchor:none">'
      + `<div role="row" style="${GRID};position:sticky;top:0;z-index:1;padding:0 8px;background:var(--card)">`
      + COLUMNS.map(([col, key, right]) => {
        const align = `text-align:${right ? 'right' : 'left'}`;
        if (!key) return `<div role="columnheader" style="font-size:13px;font-weight:600;${align}" data-v25-procs="head-${col}"></div>`;
        return '<div role="columnheader">'
          + `<button type="button" class="v25-seg" data-v25-procs-sort="${col}" style="width:100%;padding:0;${align}">`
          + `<span data-v25-procs="head-${col}"></span><span aria-hidden="true" data-v25-procs="arrow-${col}"></span>`
          + '</button></div>';
      }).join('')
      + '</div>'
      + '<div role="rowgroup" data-v25-procs="rows"></div>'
      + '</div></div>'
      + '</section>';

    const refs = {};
    for (const el of container.querySelectorAll('[data-v25-procs]')) {
      refs[el.getAttribute('data-v25-procs')] = el;
    }
    const viewButtons = [...container.querySelectorAll('[data-v25-procs-view]')];
    const sortButtons = [...container.querySelectorAll('[data-v25-procs-sort]')];

    const treeAvailable = () => model.hasTree && Boolean(win.RogProcsGroups);

    // The rows on screen, in order. The tree only takes its shape from groupByTree: figures and
    // names stay each process's own, and a match keeps its ancestors so the branch reads.
    function arrange() {
      const match = (r) => !query || (r.name || '').toLowerCase().includes(query) || String(r.pid).includes(query);
      if (view !== 'tree' || !treeAvailable()) {
        return Table.sortRows(model.rows.filter(match), sort).map((row) => ({ row, level: 1 }));
      }
      const byPid = new Map(model.rows.map((r) => [r.pid, r]));
      const walk = (nodes, level) => Table.sortRows(nodes.map((node) => ({ ...byPid.get(node.pid), node })), sort)
        .flatMap((row) => {
          const below = walk(row.node.children, level + 1);
          return below.length || match(row) ? [{ row, level }, ...below] : [];
        });
      return walk(win.RogProcsGroups.groupByTree(model.rows), 1);
    }

    function makeRow(pid) {
      const el = doc.createElement('div');
      el.setAttribute('role', 'row');
      el.setAttribute('data-pid', String(pid));
      el.setAttribute('style', `${GRID};cursor:pointer;scroll-margin-top:34px`);
      const cells = {};
      for (const [col, , right] of COLUMNS) {
        const cell = doc.createElement('span');
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('data-v25-procs-cell', col);
        cell.setAttribute('style', `overflow:hidden;white-space:nowrap;text-overflow:ellipsis;text-align:${right ? 'right' : 'left'}`);
        if (right) cell.className = 'v25-tnum';
        el.appendChild(cell);
        cells[col] = cell;
      }
      const item = { el, cells };
      rowEls.set(pid, item);
      return item;
    }

    function renderRows(list) {
      const body = refs.rows;
      const active = doc.activeElement;
      const hadFocus = Boolean(active) && body.contains(active);
      const before = [...shown];

      shown = new Set(list.map((item) => item.row.pid));
      for (const [pid, item] of rowEls) {
        if (shown.has(pid)) continue;
        item.el.remove();
        rowEls.delete(pid);
      }
      if (hadFocus) stopPid = Number(active.getAttribute('data-pid'));
      if (!shown.has(stopPid)) {
        // a process that ended leaves its place to its neighbour; one the search hides does not
        const at = before.indexOf(stopPid);
        const left = hadFocus || !model.rows.some((r) => r.pid === stopPid);
        if (at >= 0 && left && list.length) stopPid = list[Math.min(at, list.length - 1)].row.pid;
        else stopPid = selected && shown.has(selected.pid) ? selected.pid : (list.length ? list[0].row.pid : null);
      }

      list.forEach(({ row, level }, index) => {
        const { el, cells } = rowEls.get(row.pid) || makeRow(row.pid);
        for (const [col] of COLUMNS) setText(cells[col], cellText[col](row));
        setAttr(cells.name, 'title', row.name);
        setAttr(cells.user, 'title', row.user);
        cells.name.style.paddingLeft = `${Math.min(level - 1, MAX_INDENT) * 16}px`;
        const chosen = Boolean(selected) && selected.pid === row.pid;
        setAttr(el, 'class', chosen ? 'v25-it on' : 'v25-it');
        setAttr(el, 'aria-selected', String(chosen));
        setAttr(el, 'aria-level', view === 'tree' ? String(level) : null);
        setAttr(el, 'tabindex', row.pid === stopPid ? '0' : '-1');
        // a bar as well as a tint: the choice is never told by colour alone
        el.style.boxShadow = chosen ? 'inset 3px 0 0 var(--acc)' : '';
        if (body.children[index] !== el) body.insertBefore(el, body.children[index] || null);
      });

      // moving or removing the focused row drops focus: give it back without moving the scroll
      if (hadFocus && doc.activeElement !== active) {
        rowEls.get(stopPid)?.el.focus({ preventScroll: true });
      }
    }

    function render() {
      const held = container.contains(doc.activeElement);
      setText(refs.title, t('v25.page.procs'));
      refs.views.setAttribute('aria-label', t('procspage.view'));
      for (const button of viewButtons) {
        const name = button.getAttribute('data-v25-procs-view');
        setText(button, t(name === 'tree' ? 'procspage.tree' : 'v25.page.procs'));
        setAttr(button, 'class', name === view ? 'v25-seg on' : 'v25-seg');
        setAttr(button, 'aria-pressed', String(name === view));
      }
      const hint = t('procs.all_filter');
      setAttr(refs.search, 'aria-label', hint);
      setAttr(refs.search, 'placeholder', hint);
      setText(refs.end, t('procspage.end'));
      setText(refs.retry, t('procspage.retry'));
      for (const [col, key] of COLUMNS) {
        setText(refs[`head-${col}`], HEADINGS[col] ? t(HEADINGS[col]) : 'PID');
        if (!key) continue;
        const state = Table.headerState(sort, key);
        setText(refs[`arrow-${col}`], state.arrow ? ` ${state.arrow}` : '');
      }
      for (const button of sortButtons) {
        const key = button.getAttribute('data-v25-procs-sort') === 'mem' ? 'mem_mb' : button.getAttribute('data-v25-procs-sort');
        setAttr(button.parentNode, 'aria-sort', Table.headerState(sort, key).ariaSort);
      }

      const list = loaded ? arrange() : [];
      refs.grid.setAttribute('role', view === 'tree' ? 'treegrid' : 'grid');
      refs.grid.setAttribute('aria-label', t('v25.page.procs'));
      refs.table.hidden = !list.length;
      renderRows(list);

      let note = '';
      if (!loaded) note = failed ? '' : t('procspage.loading');
      else if (!model.rows.length) note = t('procspage.none');
      else if (!list.length) note = t('procspage.no_match');
      else if (view === 'tree' && !treeAvailable()) note = t('procspage.flat');
      setText(refs.note, note);
      refs.note.hidden = !note;

      let error = '';
      if (failed) error = t(loaded ? 'procspage.stale' : 'procspage.error');
      setText(refs.error, error);
      refs.alert.hidden = !failed;

      // never end a process the search is hiding
      refs.end.disabled = ending || !selected || !shown.has(selected.pid);
      refs.end.style.opacity = refs.end.disabled ? '.5' : '';
      refs.end.style.cursor = refs.end.disabled ? 'default' : '';

      // a control that left, hid or was disabled hands its focus to the search; End process
      // gets it back, or passes it on, once its confirmation is answered
      const active = doc.activeElement;
      const lost = !container.contains(active) || active.closest('[hidden]') || (active.disabled && !ending);
      if (held && lost) refs.search.focus({ preventScroll: true });
    }

    function load() {
      pending = true;
      askedAt = now();
      new Promise((resolve) => { resolve(rog.listAllProcs()); })
        .then((reply) => (reply && reply.ok !== false && Array.isArray(reply.procs) ? reply : null), () => null)
        .then((reply) => {
          pending = false;
          if (destroyed) return;
          failed = !reply;
          if (reply) {
            model = extractProcsModel(reply);
            loaded = true;
            if (selected && !model.rows.some((r) => r.pid === selected.pid && identity(r) === selected.id)) selected = null;
          }
          render();
        });
    }

    function update() {
      if (destroyed || pending || container.hidden || doc.hidden) return;
      if (now() - askedAt >= REFRESH_MS) load();
    }

    function choose(el) {
      const pid = Number(el.getAttribute('data-pid'));
      const row = model.rows.find((r) => r.pid === pid);
      if (!row) return;
      selected = { pid, id: identity(row) };
      stopPid = pid;
      render();
    }

    async function endSelected() {
      if (ending || !selected || !shown.has(selected.pid) || !win.RogProcessActionView) return;
      const { pid } = selected;
      const row = model.rows.find((r) => r.pid === pid);
      ending = true;
      stopPid = pid; // so the neighbour is counted from the process that ends
      render();
      let result = null;
      try {
        // confirmation and messages belong to RogProcessActionView
        result = await win.RogProcessActionView.request(pid, row.name ?? String(pid));
      } catch (_) { /* the process stays listed */ }
      if (destroyed) return;
      ending = false;
      const ended = Boolean(result && result.ok);
      if (ended) {
        model = { ...model, rows: model.rows.filter((r) => r.pid !== pid) };
        if (selected && selected.pid === pid) selected = null; // another row may be chosen by now
        askedAt = -Infinity;
      }
      const active = doc.activeElement;
      const lost = !active || active === doc.body || active === refs.end;
      render();
      if (!lost) return;
      const target = (ended ? rowEls.get(stopPid)?.el : !refs.end.disabled && refs.end) || refs.search;
      target.focus({ preventScroll: !ended });
    }

    refs.rows.addEventListener('click', (event) => {
      const el = event.target.closest('[data-pid]');
      if (el) choose(el);
    });
    refs.rows.addEventListener('keydown', (event) => {
      const el = event.target.closest('[data-pid]');
      if (!el) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        choose(el);
        return;
      }
      const all = Array.from(refs.rows.children);
      const at = all.indexOf(el);
      const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: all.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      const next = all[to];
      if (!next) return;
      el.setAttribute('tabindex', '-1');
      next.setAttribute('tabindex', '0');
      stopPid = Number(next.getAttribute('data-pid'));
      next.focus();
      next.scrollIntoView({ block: 'nearest' }); // already focused but scrolled away
    });
    refs.search.addEventListener('input', () => {
      query = refs.search.value.trim().toLowerCase();
      render();
    });
    refs.end.addEventListener('click', endSelected);
    refs.retry.addEventListener('click', () => {
      failed = false;
      if (!pending) load();
      render();
    });
    for (const button of viewButtons) {
      button.addEventListener('click', () => {
        view = button.getAttribute('data-v25-procs-view');
        render();
      });
    }
    for (const button of sortButtons) {
      button.addEventListener('click', () => {
        const col = button.getAttribute('data-v25-procs-sort');
        sort = Table.toggleSort(sort, col === 'mem' ? 'mem_mb' : col);
        render();
      });
    }

    render();
    update();

    return {
      update,
      refreshLabels: render,
      destroy() {
        destroyed = true;
        container.replaceChildren();
      },
    };
  }

  const api = { extractProcsModel, createProcsPage };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageProcs = api;
})(typeof window !== 'undefined' ? window : null);
