/*
 * v25 "Programs using memory" and "Programs using video memory": one card, mounted below the
 * graphs of the Memory and graphics pages. It reads rog.memoryUsers() only while that page is on
 * screen, at most every 3 s; a row opens Processes filtered by that program's name.
 * Classic IIFE exposing window.RogV25MemoryUsers and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const EVERY_MS = 3000;
  const STALL_MS = 10000;
  const FIRST = 10;

  const TEXT = {
    'memusers.title_ram': {
      en: 'Programs using memory', es: 'Programas que usan memoria', fr: 'Programmes qui utilisent la mémoire',
      it: 'Programmi che usano la memoria', pt: 'Programas que usam memória', zh: '占用内存的程序',
      ja: 'メモリを使用しているプログラム', ko: '메모리를 사용하는 프로그램',
    },
    'memusers.title_vram': {
      en: 'Programs using video memory', es: 'Programas que usan memoria de video',
      fr: 'Programmes qui utilisent la mémoire vidéo', it: 'Programmi che usano la memoria video',
      pt: 'Programas que usam memória de vídeo', zh: '占用显存的程序',
      ja: 'ビデオメモリを使用しているプログラム', ko: '비디오 메모리를 사용하는 프로그램',
    },
    'memusers.col_program': {
      en: 'Program', es: 'Programa', fr: 'Programme', it: 'Programma', pt: 'Programa', zh: '程序',
      ja: 'プログラム', ko: '프로그램',
    },
    'memusers.col_count': {
      en: 'Processes', es: 'Procesos', fr: 'Processus', it: 'Processi', pt: 'Processos', zh: '进程数',
      ja: 'プロセス数', ko: '프로세스',
    },
    'memusers.col_size': {
      en: 'Memory', es: 'Memoria', fr: 'Mémoire', it: 'Memoria', pt: 'Memória', zh: '内存',
      ja: 'メモリ', ko: '메모리',
    },
    'memusers.col_share': {
      en: 'Share', es: 'Parte', fr: 'Part', it: 'Quota', pt: 'Parte', zh: '占比', ja: '割合', ko: '비율',
    },
    'memusers.show_all': {
      en: 'Show all ({n})', es: 'Ver todos ({n})', fr: 'Tout afficher ({n})', it: 'Mostra tutti ({n})',
      pt: 'Mostrar todos ({n})', zh: '显示全部 ({n})', ja: 'すべて表示 ({n})', ko: '모두 보기 ({n})',
    },
    'memusers.show_less': {
      en: 'Show fewer', es: 'Ver menos', fr: 'Afficher moins', it: 'Mostra meno', pt: 'Mostrar menos',
      zh: '收起', ja: '一部のみ表示', ko: '간략히 보기',
    },
    'memusers.open': {
      en: 'Show {name} in Processes', es: 'Ver {name} en Procesos', fr: 'Voir {name} dans Processus',
      it: 'Mostra {name} in Processi', pt: 'Ver {name} em Processos', zh: '在进程中显示 {name}',
      ja: 'プロセスで {name} を表示', ko: '프로세스에서 {name} 보기',
    },
    'memusers.loading': {
      en: 'Reading programs…', es: 'Leyendo programas…', fr: 'Lecture des programmes…',
      it: 'Lettura dei programmi…', pt: 'A ler os programas…', zh: '正在读取程序…',
      ja: 'プログラムを読み込み中…', ko: '프로그램을 읽는 중…',
    },
    'memusers.error': {
      en: 'The list of programs could not be read.', es: 'No se pudo leer la lista de programas.',
      fr: 'Impossible de lire la liste des programmes.', it: 'Impossibile leggere l’elenco dei programmi.',
      pt: 'Não foi possível ler a lista de programas.', zh: '无法读取程序列表。',
      ja: 'プログラムの一覧を読み込めませんでした。', ko: '프로그램 목록을 읽지 못했습니다.',
    },
    'memusers.stale': {
      en: 'This list is not being updated.', es: 'Esta lista no se está actualizando.',
      fr: 'Cette liste n’est plus actualisée.', it: 'Questo elenco non si sta aggiornando.',
      pt: 'Esta lista não está a ser atualizada.', zh: '此列表未在更新。',
      ja: 'この一覧は更新されていません。', ko: '이 목록이 업데이트되지 않고 있습니다.',
    },
    'memusers.retry': {
      en: 'Try again', es: 'Reintentar', fr: 'Réessayer', it: 'Riprova', pt: 'Tentar novamente',
      zh: '重试', ja: '再試行', ko: '다시 시도',
    },
    'memusers.asleep': {
      en: 'The card is asleep: nothing is using it', es: 'La tarjeta está en reposo: nada la está usando',
      fr: 'La carte est en veille : rien ne l’utilise', it: 'La scheda è in sospensione: nulla la sta usando',
      pt: 'A placa está em repouso: nada a está a usar', zh: '显卡处于休眠状态：没有程序在使用它',
      ja: 'カードはスリープ中です。使用しているものはありません', ko: '카드가 절전 상태입니다. 사용 중인 항목이 없습니다',
    },
    'memusers.empty': {
      en: 'No program is using video memory.', es: 'Ningún programa usa memoria de video.',
      fr: 'Aucun programme n’utilise la mémoire vidéo.', it: 'Nessun programma usa la memoria video.',
      pt: 'Nenhum programa está a usar memória de vídeo.', zh: '没有程序占用显存。',
      ja: 'ビデオメモリを使用しているプログラムはありません。', ko: '비디오 메모리를 사용하는 프로그램이 없습니다.',
    },
    'memusers.empty_own': {
      en: 'None of your programs is using video memory.', es: 'Ninguno de tus programas usa memoria de video.',
      fr: 'Aucun de vos programmes n’utilise la mémoire vidéo.',
      it: 'Nessuno dei tuoi programmi usa la memoria video.',
      pt: 'Nenhum dos seus programas está a usar memória de vídeo.', zh: '您的程序均未占用显存。',
      ja: 'あなたのプログラムはビデオメモリを使用していません。', ko: '비디오 메모리를 사용하는 내 프로그램이 없습니다.',
    },
    'memusers.own': {
      en: 'Only your programs are listed.', es: 'Solo aparecen tus programas.',
      fr: 'Seuls vos programmes sont listés.', it: 'Sono elencati solo i tuoi programmi.',
      pt: 'Só aparecem os seus programas.', zh: '仅列出您自己的程序。',
      ja: 'あなたのプログラムのみを表示しています。', ko: '내 프로그램만 표시됩니다.',
    },
    'memusers.shared': {
      en: 'This graphics chip has no memory of its own: these figures are RAM.',
      es: 'Este chip gráfico no tiene memoria propia: estas cifras son de la RAM.',
      fr: 'Cette puce graphique n’a pas de mémoire propre : ces chiffres sont de la RAM.',
      it: 'Questo chip grafico non ha memoria propria: queste cifre sono di RAM.',
      pt: 'Este chip gráfico não tem memória própria: estes valores são de RAM.',
      zh: '该图形芯片没有独立显存：这些数值来自内存。',
      ja: 'このグラフィックチップには専用メモリがありません。数値はRAMの使用量です。',
      ko: '이 그래픽 칩에는 전용 메모리가 없습니다. 이 수치는 RAM입니다.',
    },
    'memusers.unsupported': {
      en: 'These programs cannot be listed on this system.',
      es: 'En este sistema no se pueden listar estos programas.',
      fr: 'Ces programmes ne peuvent pas être listés sur ce système.',
      it: 'Su questo sistema non è possibile elencare questi programmi.',
      pt: 'Não é possível listar estes programas neste sistema.', zh: '此系统无法列出这些程序。',
      ja: 'このシステムではこれらのプログラムを一覧表示できません。',
      ko: '이 시스템에서는 이 프로그램을 나열할 수 없습니다.',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  function fmtSize(mb) {
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GiB` : `${Math.round(mb)} MiB`;
  }

  function fmtShare(pct) {
    if (pct === null) return '—';
    return pct < 1 ? '<1 %' : `${Math.round(pct)} %`;
  }

  function create(opts) {
    const doc = opts.document || root.document;
    const win = opts.window || root;
    const rog = opts.rog || win.rog;
    const { container, target } = opts;
    const vram = target !== 'ram';

    function t(key, vars) {
      const translate = opts.t || win.t;
      let out = typeof translate === 'function' ? translate(key, vars) : null;
      if (!out || out === key) {
        const lang = String((win.i18n && win.i18n.get && win.i18n.get()) || 'en').slice(0, 2);
        out = TEXT[key][lang] || TEXT[key].en;
      }
      return String(out).replace(/\{(\w+)\}/g, (m, name) => (vars && name in vars ? vars[name] : m));
    }

    function node(tag, className, parent) {
      const el = doc.createElement(tag);
      if (className) el.className = className;
      if (parent) parent.appendChild(el);
      return el;
    }

    const el = node('section', 'v25-card v25-mu', container);
    el.setAttribute('data-v25-mu', target);
    const title = node('h2', 'v25-ch', el);
    title.setAttribute('tabindex', '-1'); // takes the focus of a control that leaves
    const status = node('div', 'v25-mu-status', el);
    const note = node('p', 'v25-mu-note', status);
    note.setAttribute('role', 'status');
    const retry = node('button', 'v25-btn v25-mu-retry', status);
    retry.setAttribute('type', 'button');
    const head = node('div', 'v25-mu-cols v25-mu-head', el);
    head.setAttribute('aria-hidden', 'true'); // each row says its own words
    const headings = ['col_program', '', 'col_count', 'col_size', 'col_share']
      .map((key) => [key, node('span', '', head)]);
    const list = node('div', 'v25-mu-list', el);
    const hint = node('p', 'v25-mu-hint', el);
    const more = node('button', 'v25-btn v25-mu-more', el);
    more.setAttribute('type', 'button');

    let data = null;
    let failed = false;
    let pending = null;
    let startedAt = -Infinity;
    let all = false;
    let timer = null;
    const rows = new Map(); // program name -> its row

    function openProcesses(name) {
      const link = doc.querySelector('[data-v25-page="procs"]');
      if (!link) return;
      link.click();
      const search = doc.querySelector('[data-v25-procs="search"]');
      if (!search) return;
      search.value = name;
      search.dispatchEvent(new win.Event('input'));
      search.focus();
    }

    function rowFor(name) {
      let row = rows.get(name);
      if (row) return row;
      const button = node('button', 'v25-mu-cols v25-mu-row');
      button.setAttribute('type', 'button');
      const cell = (className) => node('span', className, button);
      row = { button, name: cell('v25-mu-name') };
      const bar = cell('v25-bar v25-mu-bar');
      bar.setAttribute('aria-hidden', 'true');
      row.fill = node('span', 'v25-bar-fill', bar);
      row.count = cell('v25-mu-num');
      row.size = cell('v25-mu-num');
      row.share = cell('v25-mu-num');
      button.addEventListener('click', () => openProcesses(name));
      rows.set(name, row);
      return row;
    }

    // Writing the same text again would make a screen reader repeat it every 3 s.
    function write(into, text) {
      if (into.textContent !== text) into.textContent = text;
    }

    function fillRow(program) {
      const row = rowFor(program.name);
      const pct = data.total_mb ? Math.min(100, (program.mb / data.total_mb) * 100) : null;
      const values = { name: program.name, count: program.count, size: fmtSize(program.mb), share: fmtShare(pct) };
      for (const key of ['name', 'count', 'size', 'share']) write(row[key], String(values[key]));
      row.fill.style.width = `${pct === null ? 0 : Math.round(pct * 10) / 10}%`;
      row.button.setAttribute('title', t('memusers.open', { name: program.name }));
      row.button.setAttribute('aria-label', `${t('memusers.col_program')} ${values.name}, `
        + `${t('memusers.col_count')} ${values.count}, ${t('memusers.col_size')} ${values.size}, `
        + `${t('memusers.col_share')} ${values.share}. ${t('memusers.open', { name: program.name })}`);
      return row.button;
    }

    function noteText(programs) {
      if (failed) return t(data ? 'memusers.stale' : 'memusers.error');
      if (!data) return t('memusers.loading');
      if (data.state === 'asleep') return t('memusers.asleep');
      if (data.state === 'unsupported') return t('memusers.unsupported');
      if (!programs.length) return t(data.own_only ? 'memusers.empty_own' : 'memusers.empty');
      return '';
    }

    function render() {
      const focused = el.contains(doc.activeElement) ? doc.activeElement : null;
      const programs = data && data.state === 'ok' ? data.programs : [];
      el.hidden = Boolean(data && data.state === 'none'); // no such card on this computer
      write(title, t(vram ? 'memusers.title_vram' : 'memusers.title_ram'));
      for (const [key, span] of headings) write(span, key ? t(`memusers.${key}`) : '');

      write(note, noteText(programs));
      note.hidden = !note.textContent;
      write(retry, t('memusers.retry'));
      retry.hidden = !failed;
      status.hidden = note.hidden && retry.hidden;

      // the list is rebuilt in the new order; the program under the keyboard keeps the focus
      const held = [...rows.values()].find((row) => row.button === doc.activeElement);
      const shown = all ? programs : programs.slice(0, FIRST);
      const buttons = shown.map(fillRow);
      const same = buttons.length === list.children.length && buttons.every((b, i) => list.children[i] === b);
      if (!same) {
        const at = held ? [...list.children].indexOf(held.button) : -1;
        list.replaceChildren();
        buttons.forEach((button) => list.appendChild(button));
        // a program that left the list hands the focus to the row now in its place
        const next = held && (buttons.includes(held.button) ? held.button : buttons[Math.min(at, buttons.length - 1)]);
        if (next) next.focus({ preventScroll: true });
      }
      head.hidden = !shown.length;
      list.hidden = !shown.length;

      const hints = [];
      if (data && data.state === 'ok') {
        if (data.shared) hints.push(t('memusers.shared'));
        if (data.own_only && programs.length) hints.push(t('memusers.own'));
      }
      write(hint, hints.join(' '));
      hint.hidden = !hints.length;
      more.hidden = programs.length <= FIRST;
      write(more, all ? t('memusers.show_less') : t('memusers.show_all', { n: programs.length }));
      more.setAttribute('aria-expanded', String(all));
      if (focused && (focused.hidden || !el.contains(doc.activeElement))) title.focus({ preventScroll: true });
    }

    function done(token, reply) {
      if (token !== pending) return; // given up on, or the card is gone
      pending = null;
      failed = !(reply && reply.ok && Array.isArray(reply.programs));
      if (!failed) data = reply;
      render();
    }

    function read() {
      const token = {};
      pending = token;
      startedAt = win.performance.now();
      new Promise((resolve) => resolve(rog.memoryUsers(target)))
        .then((reply) => done(token, reply), () => done(token, null));
    }

    // the window itself may be hidden (tray), or the page that holds the card
    function onScreen() {
      if (doc.hidden) return false;
      for (let n = container; n; n = n.parentNode) if (n.hidden) return false;
      return true;
    }

    function tick() {
      if (!onScreen()) return;
      const waited = win.performance.now() - startedAt;
      if (pending) {
        if (waited >= STALL_MS) done(pending, null);
      } else if (waited >= EVERY_MS) read();
    }

    retry.addEventListener('click', () => {
      failed = false;
      if (!pending) read();
      render();
    });
    more.addEventListener('click', () => {
      all = !all;
      render();
    });

    if (rog && typeof rog.memoryUsers === 'function') {
      render();
      timer = win.setInterval(tick, 1000);
      tick();
    } else el.hidden = true;

    return {
      el,
      refreshLabels() { if (timer !== null) render(); },
      destroy() {
        if (timer !== null) win.clearInterval(timer);
        timer = null;
        pending = null;
        el.remove();
      },
    };
  }

  const api = { TEXT, create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25MemoryUsers = api;
})(typeof window !== 'undefined' ? window : null);
