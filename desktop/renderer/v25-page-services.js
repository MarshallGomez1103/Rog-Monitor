/*
 * v25 Startup and services page: system services, user services and startup apps.
 * Read only: the one call is listServices(), on the first visit and on Refresh or Try again.
 * Classic IIFE exposing window.RogV25PageServices and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const DASH = '—';
  const GROUPS = ['system', 'user', 'autostart'];

  const TEXT = {
    'svcpage.view': { en: 'View', es: 'Vista', fr: 'Affichage', it: 'Vista', pt: 'Vista', zh: '视图', ja: '表示', ko: '보기' },
    'svcpage.system': {
      en: 'System services', es: 'Servicios del sistema', fr: 'Services système', it: 'Servizi di sistema',
      pt: 'Serviços do sistema', zh: '系统服务', ja: 'システムサービス', ko: '시스템 서비스',
    },
    'svcpage.user': {
      en: 'User services', es: 'Servicios de usuario', fr: 'Services utilisateur', it: 'Servizi utente',
      pt: 'Serviços do utilizador', zh: '用户服务', ja: 'ユーザーサービス', ko: '사용자 서비스',
    },
    'svcpage.autostart': {
      en: 'Startup apps', es: 'Apps al inicio', fr: 'Applications au démarrage', it: 'App all’avvio',
      pt: 'Apps no arranque', zh: '启动应用', ja: 'スタートアップアプリ', ko: '시작 앱',
    },
    'svcpage.filter': {
      en: 'Filter by name or description', es: 'Filtrar por nombre o descripción', fr: 'Filtrer par nom ou description',
      it: 'Filtra per nome o descrizione', pt: 'Filtrar por nome ou descrição', zh: '按名称或描述筛选',
      ja: '名前または説明で絞り込み', ko: '이름 또는 설명으로 필터',
    },
    'svcpage.refresh': {
      en: 'Refresh', es: 'Actualizar', fr: 'Actualiser', it: 'Aggiorna',
      pt: 'Atualizar', zh: '刷新', ja: '更新', ko: '새로 고침',
    },
    'svcpage.retry': {
      en: 'Try again', es: 'Reintentar', fr: 'Réessayer', it: 'Riprova',
      pt: 'Tentar novamente', zh: '重试', ja: '再試行', ko: '다시 시도',
    },
    'svcpage.loading': {
      en: 'Reading services…', es: 'Leyendo servicios…', fr: 'Lecture des services…', it: 'Lettura dei servizi…',
      pt: 'A ler os serviços…', zh: '正在读取服务…', ja: 'サービスを読み込み中…', ko: '서비스를 읽는 중…',
    },
    'svcpage.none': {
      en: 'Nothing found', es: 'No se encontró nada', fr: 'Aucun résultat', it: 'Nessun risultato',
      pt: 'Nada encontrado', zh: '未找到任何项目', ja: '該当する項目はありません', ko: '찾은 항목이 없습니다',
    },
    'svcpage.error': {
      en: 'The services and startup apps could not be read. Try again in a few seconds.',
      es: 'No se pudieron leer los servicios ni las apps de inicio. Vuelve a intentarlo en unos segundos.',
      fr: 'Impossible de lire les services et les applications au démarrage. Réessayez dans quelques secondes.',
      it: 'Impossibile leggere i servizi e le app all’avvio. Riprova tra qualche secondo.',
      pt: 'Não foi possível ler os serviços e as apps de arranque. Tente novamente daqui a alguns segundos.',
      zh: '无法读取服务和启动应用。请几秒后重试。',
      ja: 'サービスとスタートアップアプリを読み込めませんでした。数秒後にもう一度お試しください。',
      ko: '서비스와 시작 앱을 읽지 못했습니다. 잠시 후 다시 시도하세요.',
    },
    'svcpage.stale': {
      en: 'The services and startup apps could not be updated. These are the last values read.',
      es: 'No se pudieron actualizar los servicios ni las apps de inicio. Estos son los últimos valores leídos.',
      fr: 'Impossible d’actualiser les services et les applications au démarrage. Voici les dernières valeurs lues.',
      it: 'Impossibile aggiornare i servizi e le app all’avvio. Questi sono gli ultimi valori letti.',
      pt: 'Não foi possível atualizar os serviços e as apps de arranque. Estes são os últimos valores lidos.',
      zh: '无法更新服务和启动应用。以下是最后一次读取的数据。',
      ja: 'サービスとスタートアップアプリを更新できませんでした。最後に読み込んだ内容を表示しています。',
      ko: '서비스와 시작 앱을 업데이트하지 못했습니다. 마지막으로 읽은 내용입니다.',
    },
    'svcpage.partial': {
      en: 'Some information could not be read: {names}.',
      es: 'No se pudo leer parte de la información: {names}.',
      fr: 'Certaines informations n’ont pas pu être lues : {names}.',
      it: 'Non è stato possibile leggere alcune informazioni: {names}.',
      pt: 'Não foi possível ler parte das informações: {names}.',
      zh: '部分信息无法读取：{names}。',
      ja: '一部の情報を読み込めませんでした: {names}。',
      ko: '일부 정보를 읽지 못했습니다: {names}.',
    },
    'svcpage.col_name': { en: 'Name', es: 'Nombre', fr: 'Nom', it: 'Nome', pt: 'Nome', zh: '名称', ja: '名前', ko: '이름' },
    'svcpage.col_state': { en: 'State', es: 'Estado', fr: 'État', it: 'Stato', pt: 'Estado', zh: '状态', ja: '状態', ko: '상태' },
    'svcpage.col_startup': {
      en: 'Startup', es: 'Arranque', fr: 'Démarrage', it: 'Avvio', pt: 'Arranque', zh: '启动方式', ja: '自動起動', ko: '자동 시작',
    },
    'svcpage.col_desc': {
      en: 'Description', es: 'Descripción', fr: 'Description', it: 'Descrizione', pt: 'Descrição', zh: '描述', ja: '説明', ko: '설명',
    },
    'svcpage.running': {
      en: 'Running', es: 'En ejecución', fr: 'En cours', it: 'In esecuzione', pt: 'Em execução', zh: '运行中', ja: '実行中', ko: '실행 중',
    },
    'svcpage.finished': {
      en: 'Finished', es: 'Terminado', fr: 'Terminé', it: 'Completato', pt: 'Concluído', zh: '已完成', ja: '完了', ko: '완료됨',
    },
    'svcpage.active': { en: 'Active', es: 'Activo', fr: 'Actif', it: 'Attivo', pt: 'Ativo', zh: '活动', ja: '有効', ko: '활성' },
    'svcpage.stopped': {
      en: 'Stopped', es: 'Detenido', fr: 'Arrêté', it: 'Arrestato', pt: 'Parado', zh: '已停止', ja: '停止', ko: '중지됨',
    },
    'svcpage.failed': { en: 'Failed', es: 'Con error', fr: 'En échec', it: 'Non riuscito', pt: 'Falhou', zh: '失败', ja: '失敗', ko: '실패' },
    'svcpage.starting': {
      en: 'Starting', es: 'Iniciando', fr: 'Démarrage en cours', it: 'In avvio', pt: 'A iniciar', zh: '启动中', ja: '起動中', ko: '시작 중',
    },
    'svcpage.stopping': {
      en: 'Stopping', es: 'Deteniéndose', fr: 'Arrêt en cours', it: 'In arresto', pt: 'A parar', zh: '停止中', ja: '停止処理中', ko: '중지 중',
    },
    'svcpage.reloading': {
      en: 'Reloading', es: 'Recargando', fr: 'Rechargement', it: 'Ricaricamento', pt: 'A recarregar', zh: '重新加载中',
      ja: '再読み込み中', ko: '다시 불러오는 중',
    },
    'svcpage.enabled': {
      en: 'Enabled', es: 'Activado', fr: 'Activé', it: 'Abilitato', pt: 'Ativado', zh: '已启用', ja: 'オン', ko: '사용',
    },
    'svcpage.enabled_runtime': {
      en: 'Enabled until restart', es: 'Activado hasta reiniciar', fr: 'Activé jusqu’au redémarrage',
      it: 'Abilitato fino al riavvio', pt: 'Ativado até reiniciar', zh: '启用至重启', ja: '再起動までオン', ko: '다시 시작 전까지 사용',
    },
    'svcpage.disabled': {
      en: 'Disabled', es: 'Desactivado', fr: 'Désactivé', it: 'Disabilitato', pt: 'Desativado', zh: '已禁用', ja: 'オフ', ko: '사용 안 함',
    },
    'svcpage.on_demand': {
      en: 'When needed', es: 'Cuando se necesita', fr: 'Si nécessaire', it: 'Quando serve', pt: 'Quando necessário',
      zh: '按需启动', ja: '必要なとき', ko: '필요할 때',
    },
    'svcpage.masked': {
      en: 'Blocked', es: 'Bloqueado', fr: 'Bloqué', it: 'Bloccato', pt: 'Bloqueado', zh: '已屏蔽', ja: 'ブロック中', ko: '차단됨',
    },
    'svcpage.generated': {
      en: 'Automatic', es: 'Automático', fr: 'Automatique', it: 'Automatico', pt: 'Automático', zh: '自动生成', ja: '自動生成', ko: '자동 생성',
    },
    'svcpage.alias': {
      en: 'Alias', es: 'Otro nombre', fr: 'Autre nom', it: 'Altro nome', pt: 'Outro nome', zh: '别名', ja: '別名', ko: '별칭',
    },
    'svcpage.transient': {
      en: 'Temporary', es: 'Temporal', fr: 'Temporaire', it: 'Temporaneo', pt: 'Temporário', zh: '临时', ja: '一時的', ko: '임시',
    },
    'svcpage.linked': {
      en: 'Linked', es: 'Enlazado', fr: 'Lié', it: 'Collegato', pt: 'Ligado por atalho', zh: '已链接', ja: 'リンク済み', ko: '연결됨',
    },
    'svcpage.bad': {
      en: 'Not valid', es: 'No válido', fr: 'Non valide', it: 'Non valido', pt: 'Inválido', zh: '无效', ja: '無効な設定', ko: '잘못됨',
    },
    'svcpage.maintenance': {
      en: 'Maintenance', es: 'En mantenimiento', fr: 'En maintenance', it: 'In manutenzione', pt: 'Em manutenção',
      zh: '维护中', ja: 'メンテナンス中', ko: '유지 관리 중',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  // systemd words; one that is not listed is shown as the system wrote it
  const ACTIVE_KEYS = new Map([
    ['inactive', 'stopped'], ['failed', 'failed'], ['activating', 'starting'],
    ['deactivating', 'stopping'], ['reloading', 'reloading'], ['refreshing', 'reloading'], ['maintenance', 'maintenance'],
  ]);
  const ENABLED_KEYS = new Map([
    ['enabled', 'enabled'], ['enabled-runtime', 'enabled_runtime'], ['disabled', 'disabled'],
    ['static', 'on_demand'], ['indirect', 'on_demand'], ['masked', 'masked'], ['masked-runtime', 'masked'],
    ['generated', 'generated'], ['alias', 'alias'], ['transient', 'transient'], ['linked', 'linked'], ['linked-runtime', 'linked'],
    ['bad', 'bad'],
  ]);

  const COLUMNS = {
    system: [['name', 27], ['state', 17], ['startup', 18], ['desc', 38]],
    user: [['name', 27], ['state', 17], ['startup', 18], ['desc', 38]],
    // the reply says neither what a startup app does nor whether it is running
    autostart: [['name', 72], ['startup', 28]],
  };

  const CELL_STYLE = 'padding:6px 8px;text-align:left;vertical-align:top;overflow-wrap:anywhere;'
    + 'border-bottom:1px solid var(--line)';

  function extractServicesModel(reply) {
    const ok = Boolean(reply) && reply.ok === true && Array.isArray(reply.services) && Array.isArray(reply.autostart);
    if (!ok) return { ok, system: [], user: [], autostart: [], partial: [] };
    const listed = (list) => list.filter((item) => item && typeof item.id === 'string' && item.id);
    const services = listed(reply.services);
    return {
      ok,
      system: services.filter((s) => s.scope === 'system'),
      user: services.filter((s) => s.scope === 'user'),
      autostart: listed(reply.autostart),
      partial: Array.isArray(reply.partial) ? reply.partial : [],
    };
  }

  const textOrDash = (v) => (typeof v === 'string' && v ? v : DASH);

  // the name on screen, without the file type every entry of its group shares
  function nameOf(group, item) {
    if (group !== 'autostart') return item.id.replace(/\.service$/, '');
    return typeof item.name === 'string' && item.name ? item.name : item.id.replace(/\.desktop$/, '');
  }

  function stateText(t, item) {
    if (item.active === 'active') {
      if (item.sub === 'running') return t('svcpage.running');
      return t(item.sub === 'exited' ? 'svcpage.finished' : 'svcpage.active');
    }
    const key = ACTIVE_KEYS.get(item.active);
    return key ? t(`svcpage.${key}`) : textOrDash(item.active);
  }

  function startupText(t, group, item) {
    if (group === 'autostart') {
      if (typeof item.enabled !== 'boolean') return DASH;
      return t(item.enabled ? 'svcpage.enabled' : 'svcpage.disabled');
    }
    const key = ENABLED_KEYS.get(item.enabled);
    return key ? t(`svcpage.${key}`) : textOrDash(item.enabled);
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function createServicesPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || root;
    const container = opts.container || (doc && doc.getElementById('page-svc'));
    if (!container) throw new TypeError('createServicesPage requires a container element');
    const t = opts.t || (win && win.t) || ((key) => key);
    const rog = opts.rog || (win && win.rog);

    let model = null; // the last good reply
    let asked = false;
    let pending = false;
    let failed = false;
    let destroyed = false;
    let view = 'system';
    let query = '';
    const rows = { system: [], user: [], autostart: [] };

    // every text is written with textContent by render(), so the markup holds no strings
    container.innerHTML = '<header class="v25-page-head"><h1 class="v25-page-title" data-v25-svc="title"></h1>'
      + '<button type="button" class="v25-btn" data-v25-svc="refresh" data-i18n="svcpage.refresh" style="height:36px"></button></header>'
      + '<section class="v25-card">'
      + '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">'
      + '<div class="v25-segs" role="group" data-v25-svc="views">'
      + GROUPS.map((g) => (
        `<button type="button" class="v25-seg" data-v25-svc-view="${g}" data-v25-svc-label="${g}" data-i18n="svcpage.${g}"></button>`
      )).join('')
      + '</div>'
      + '<input type="search" class="v25-btn" data-v25-svc="filter" autocomplete="off" spellcheck="false"'
      + ' style="flex:1;min-width:220px;height:36px;cursor:text;font-weight:400">'
      + '</div>'
      + '<div data-v25-svc="alert" hidden>'
      + '<div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">'
      + '<span role="alert" data-v25-svc="error"></span>'
      + '<button type="button" class="v25-btn" data-v25-svc="retry" data-i18n="svcpage.retry" style="height:36px"></button>'
      + '</div></div>'
      + '<div class="v25-lb" role="status" data-v25-svc="partial" hidden></div>'
      + '<div class="v25-lb" role="status" data-v25-svc="status" hidden></div>'
      + GROUPS.map((g) => (
        `<table data-v25-svc="table-${g}" style="width:100%;table-layout:fixed;border-collapse:collapse;font-size:13px" hidden>`
        + '<thead><tr>'
        + COLUMNS[g].map(([col, width]) => (
          `<th scope="col" data-v25-svc-head="${col}" style="width:${width}%;${CELL_STYLE}"></th>`
        )).join('')
        + `</tr></thead><tbody data-v25-svc="rows-${g}"></tbody></table>`
      )).join('')
      + '</section>';

    const refs = {};
    for (const el of container.querySelectorAll('[data-v25-svc]')) {
      refs[el.getAttribute('data-v25-svc')] = el;
    }
    const viewButtons = [...container.querySelectorAll('[data-v25-svc-view]')];
    const heads = [...container.querySelectorAll('[data-v25-svc-head]')];

    function makeRow(group, item) {
      const el = doc.createElement('tr');
      const autostart = group === 'autostart';
      el.setAttribute('data-v25-svc-row', item.id);
      el.setAttribute('data-v25-svc-kind', autostart ? 'autostart' : 'service');
      el.setAttribute('data-v25-svc-scope', autostart ? item.scope || 'user' : group);
      const cells = {};
      for (const [col] of COLUMNS[group]) {
        const cell = doc.createElement(col === 'name' ? 'th' : 'td');
        if (col === 'name') cell.setAttribute('scope', 'row');
        cell.setAttribute(`data-v25-svc-${col}`, '');
        cell.setAttribute('style', CELL_STYLE);
        el.appendChild(cell);
        cells[col] = cell;
      }
      const name = nameOf(group, item);
      cells.name.textContent = name;
      if (cells.desc) cells.desc.textContent = textOrDash(item.description);
      const haystack = (autostart ? name : `${item.id}\n${item.description || ''}`).toLowerCase();
      return { el, cells, item, name, haystack };
    }

    function fill() {
      for (const group of GROUPS) {
        rows[group] = model[group].map((item) => makeRow(group, item)).sort((a, b) => a.name.localeCompare(b.name));
        refs[`rows-${group}`].replaceChildren(...rows[group].map((row) => row.el));
      }
    }

    // could not be read at all, which is not the same as having nothing in it
    const unreadable = (group) => model.partial.includes(group) && !rows[group].length;

    function render() {
      setText(refs.title, t('v25.page.svc'));
      refs.views.setAttribute('aria-label', t('svcpage.view'));
      for (const button of viewButtons) {
        const group = button.getAttribute('data-v25-svc-view');
        setText(button, t(`svcpage.${group}`));
        button.classList.toggle('on', group === view);
        button.setAttribute('aria-pressed', String(group === view));
      }
      refs.filter.setAttribute('aria-label', t('svcpage.filter'));
      refs.filter.setAttribute('placeholder', t('svcpage.filter'));
      setText(refs.refresh, t('svcpage.refresh'));
      if (pending) refs.refresh.setAttribute('aria-disabled', 'true');
      else refs.refresh.removeAttribute('aria-disabled');

      // Try again goes away with the message: the keyboard moves to Refresh before it does
      if (!failed && doc.activeElement === refs.retry) refs.refresh.focus();
      refs.alert.hidden = !failed;
      setText(refs.error, failed ? t(model ? 'svcpage.stale' : 'svcpage.error') : '');
      setText(refs.retry, t('svcpage.retry'));

      const missing = model ? GROUPS.filter((g) => model.partial.includes(g)) : [];
      refs.partial.hidden = !missing.length;
      setText(refs.partial, missing.length
        ? t('svcpage.partial', { names: missing.map((g) => t(`svcpage.${g}`)).join(', ') })
        : '');

      for (const head of heads) setText(head, t(`svcpage.col_${head.getAttribute('data-v25-svc-head')}`));

      let shown = 0;
      for (const group of GROUPS) {
        let count = 0;
        for (const { el, cells, item, haystack } of rows[group]) {
          if (cells.state) setText(cells.state, stateText(t, item));
          setText(cells.startup, startupText(t, group, item));
          el.hidden = !haystack.includes(query);
          if (!el.hidden) count += 1;
        }
        const table = refs[`table-${group}`];
        table.setAttribute('aria-label', t(`svcpage.${group}`));
        table.hidden = group !== view || !count;
        if (group === view) shown = count;
      }

      let status = '';
      if (pending && !model) status = t('svcpage.loading');
      else if (model && !shown && !unreadable(view)) status = t('svcpage.none');
      refs.status.hidden = !status;
      setText(refs.status, status);
    }

    async function load() {
      if (pending || destroyed) return;
      asked = true;
      pending = true;
      failed = false;
      render();
      let reply = null;
      try {
        reply = await rog.listServices();
      } catch (_) { /* no bridge, or a refused call: the same message as a failed reply */ }
      if (destroyed) return;
      const next = extractServicesModel(reply);
      pending = false;
      failed = !next.ok;
      if (next.ok) {
        model = next;
        fill();
      }
      render();
    }

    for (const button of viewButtons) {
      button.addEventListener('click', () => {
        view = button.getAttribute('data-v25-svc-view');
        render();
      });
    }
    refs.filter.addEventListener('input', () => {
      query = refs.filter.value.trim().toLowerCase();
      render();
    });
    refs.refresh.addEventListener('click', load);
    refs.retry.addEventListener('click', load);

    // the list is read on the first visit; after that only Refresh and Try again ask
    function update() {
      if (!asked && !container.hidden) load();
    }

    render();
    update();

    return {
      update,
      refreshLabels() {
        if (!destroyed) render();
      },
      destroy() {
        destroyed = true;
        container.replaceChildren();
      },
    };
  }

  const api = { extractServicesModel, createServicesPage };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageServices = api;
})(typeof window !== 'undefined' ? window : null);
