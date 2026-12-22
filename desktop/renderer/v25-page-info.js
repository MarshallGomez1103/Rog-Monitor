/*
 * v25 System info page: machine, age, usage and battery facts from snapshot.provenance (the same
 * view model as "My system"), the app version, the drivers and the displays. Read only.
 * Classic IIFE exposing window.RogV25PageInfo and CommonJS module.exports.
 */
(function (root) {
  'use strict';

  const DASH = '—';

  const TEXT = {
    'info.software': {
      en: 'System and drivers', es: 'Sistema y drivers', fr: 'Système et pilotes', it: 'Sistema e driver',
      pt: 'Sistema e drivers', zh: '系统与驱动', ja: 'システムとドライバー', ko: '시스템 및 드라이버',
    },
    'info.displays': {
      en: 'Displays', es: 'Pantallas', fr: 'Écrans', it: 'Schermi',
      pt: 'Telas', zh: '显示器', ja: 'ディスプレイ', ko: '디스플레이',
    },
    'info.version': {
      en: 'App version', es: 'Versión de la app', fr: 'Version de l’application', it: 'Versione dell’app',
      pt: 'Versão do app', zh: '应用版本', ja: 'アプリのバージョン', ko: '앱 버전',
    },
    'info.distro': {
      en: 'Distribution', es: 'Distribución', fr: 'Distribution', it: 'Distribuzione',
      pt: 'Distribuição', zh: '发行版', ja: 'ディストリビューション', ko: '배포판',
    },
    'info.kernel': {
      en: 'Kernel', es: 'Kernel', fr: 'Noyau', it: 'Kernel',
      pt: 'Kernel', zh: '内核', ja: 'カーネル', ko: '커널',
    },
    'info.no_driver': {
      en: 'No driver', es: 'Sin driver', fr: 'Aucun pilote', it: 'Nessun driver',
      pt: 'Sem driver', zh: '无驱动', ja: 'ドライバーなし', ko: '드라이버 없음',
    },
    'info.screen': {
      en: 'Screen {n}', es: 'Pantalla {n}', fr: 'Écran {n}', it: 'Schermo {n}',
      pt: 'Tela {n}', zh: '屏幕 {n}', ja: '画面 {n}', ko: '화면 {n}',
    },
    'info.size': {
      en: 'Size', es: 'Tamaño', fr: 'Taille', it: 'Dimensioni',
      pt: 'Tamanho', zh: '尺寸', ja: 'サイズ', ko: '크기',
    },
    'info.scaled': {
      en: 'Sizes are the desktop’s, after scaling.',
      es: 'Los tamaños son los del escritorio, después de aplicar la escala.',
      fr: 'Les tailles sont celles du bureau, après mise à l’échelle.',
      it: 'Le dimensioni sono quelle del desktop, dopo il ridimensionamento.',
      pt: 'Os tamanhos são os da área de trabalho, depois de aplicar a escala.',
      zh: '尺寸为桌面缩放后的大小。',
      ja: 'サイズはデスクトップの拡大縮小後の値です。',
      ko: '크기는 데스크톱 배율을 적용한 값입니다.',
    },
    'info.secure_boot': {
      en: 'Secure Boot', es: 'Arranque seguro (Secure Boot)', fr: 'Démarrage sécurisé (Secure Boot)',
      it: 'Avvio protetto (Secure Boot)', pt: 'Inicialização segura (Secure Boot)', zh: '安全启动', ja: 'セキュアブート', ko: '보안 부팅',
    },
    'info.secure_boot_why': {
      en: 'This app does not read this firmware setting.',
      es: 'Esta app no lee este ajuste del firmware.',
      fr: 'Cette application ne lit pas ce réglage du micrologiciel.',
      it: 'Questa app non legge questa impostazione del firmware.',
      pt: 'Este app não lê essa configuração do firmware.',
      zh: '本应用不读取此固件设置。',
      ja: 'このアプリはこのファームウェア設定を読み取りません。',
      ko: '이 앱은 이 펌웨어 설정을 읽지 않습니다.',
    },
    'info.memory_date': {
      en: 'Memory manufacture date', es: 'Fecha de fabricación de la memoria', fr: 'Date de fabrication de la mémoire',
      it: 'Data di produzione della memoria', pt: 'Data de fabricação da memória', zh: '内存生产日期', ja: 'メモリの製造日', ko: '메모리 제조일',
    },
    'info.memory_date_why': {
      en: 'The memory modules store it, but this app does not read it.',
      es: 'Los módulos de memoria la guardan, pero esta app no la lee.',
      fr: 'Les barrettes de mémoire la conservent, mais cette application ne la lit pas.',
      it: 'È memorizzata nei moduli di memoria, ma questa app non la legge.',
      pt: 'Os módulos de memória a guardam, mas este app não a lê.',
      zh: '内存模块中存有该日期，但本应用不读取。',
      ja: 'メモリモジュールに記録されていますが、このアプリは読み取りません。',
      ko: '메모리 모듈에 저장되어 있지만 이 앱은 읽지 않습니다.',
    },
    'info.gpu_load_hours': {
      en: 'GPU hours under load', es: 'Horas de GPU con carga', fr: 'Heures de GPU en charge', it: 'Ore di GPU sotto carico',
      pt: 'Horas de GPU sob carga', zh: 'GPU 负载时长', ja: 'GPU の高負荷時間', ko: 'GPU 부하 사용 시간',
    },
    'info.gpu_load_hours_why': {
      en: 'The graphics chip keeps no such counter.',
      es: 'El chip gráfico no guarda un contador así.',
      fr: 'La puce graphique ne tient pas un tel compteur.',
      it: 'Il chip grafico non tiene un contatore di questo tipo.',
      pt: 'O chip gráfico não mantém um contador assim.',
      zh: '图形芯片不保存此类计数。',
      ja: 'グラフィックスチップはこのようなカウンターを持っていません。',
      ko: '그래픽 칩에는 이런 카운터가 없습니다.',
    },
    'info.drivers_error': {
      en: 'The drivers could not be read. The other facts are still shown.',
      es: 'No se pudieron leer los drivers. Los demás datos siguen visibles.',
      fr: 'Impossible de lire les pilotes. Les autres données restent affichées.',
      it: 'Impossibile leggere i driver. Gli altri dati restano visibili.',
      pt: 'Não foi possível ler os drivers. Os outros dados continuam visíveis.',
      zh: '无法读取驱动。其他信息仍然显示。',
      ja: 'ドライバーを読み取れませんでした。ほかの情報は引き続き表示されます。',
      ko: '드라이버를 읽을 수 없습니다. 다른 정보는 계속 표시됩니다.',
    },
    'info.displays_error': {
      en: 'The screens could not be read. The other facts are still shown.',
      es: 'No se pudieron leer las pantallas. Los demás datos siguen visibles.',
      fr: 'Impossible de lire les écrans. Les autres données restent affichées.',
      it: 'Impossibile leggere gli schermi. Gli altri dati restano visibili.',
      pt: 'Não foi possível ler as telas. Os outros dados continuam visíveis.',
      zh: '无法读取屏幕。其他信息仍然显示。',
      ja: '画面を読み取れませんでした。ほかの情報は引き続き表示されます。',
      ko: '화면을 읽을 수 없습니다. 다른 정보는 계속 표시됩니다.',
    },
    'info.retry': {
      en: 'Try again', es: 'Volver a intentar', fr: 'Réessayer', it: 'Riprova',
      pt: 'Tentar de novo', zh: '重试', ja: '再試行', ko: '다시 시도',
    },
    'info.reading': {
      en: 'Reading…', es: 'Leyendo…', fr: 'Lecture…', it: 'Lettura…',
      pt: 'Lendo…', zh: '正在读取…', ja: '読み込み中…', ko: '읽는 중…',
    },
    // "My system" has no text for this field and its note; same wording as provenance_view.py
    'prov.f.system_boot_hours': {
      en: 'System power-on hours (journal)', es: 'Horas encendido del sistema (diario)',
      fr: 'Heures sous tension système (journal)', it: 'Ore di accensione sistema (journal)',
      pt: 'Horas ligado do sistema (diário)', zh: '系统通电时长（日志）', ja: 'システム通電時間（ジャーナル）', ko: '시스템 전원 켜짐 시간(저널)',
    },
    'prov.note.journal_retained_includes_sleep': {
      en: 'Sums boots still in the journal; includes suspend/sleep time.',
      es: 'Suma arranques aún en el diario; incluye tiempo en suspensión.',
      fr: 'Additionne les démarrages encore dans le journal ; inclut la veille.',
      it: 'Somma gli avvii ancora nel journal; include la sospensione.',
      pt: 'Soma os arranques ainda no diário; inclui tempo em suspensão.',
      zh: '累计仍在日志中的启动时段；包含休眠时间。',
      ja: 'ジャーナルに残る起動時間を合算（スリープ時間を含む）。',
      ko: '저널에 남은 부팅 시간을 합산하며 절전 시간을 포함합니다.',
    },
  };

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);

  // provenance groups by column, each with the fact this app cannot give, if any
  const GROUP_NEVER = { machine: 'secure_boot', age: 'memory_date', usage: 'gpu_load_hours', battery: null };

  const WRAP = 'overflow-wrap:anywhere';
  // label, reason and source stack on the left; the value keeps the right side and wraps
  const ROW = `<dt class="v25-kv-key" style="flex:1 1 0;flex-direction:column;align-items:flex-start;gap:2px;${WRAP}">`
    + '<span data-v25-info-label></span>'
    + '<span class="v25-lb" data-v25-info-note></span>'
    + '<span class="v25-lb" data-v25-info-meta></span>'
    + '</dt>'
    + `<dd class="v25-kv-val" data-v25-info-value style="white-space:normal;max-width:55%;${WRAP}"></dd>`;

  function sysInfo() {
    return (root && root.RogSysInfo) || require('./sysinfo-view.js');
  }

  function strOrNull(v) {
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  }

  function extractInfoModel(snapshot, translate) {
    const { empty, groups } = sysInfo().viewModel(snapshot, translate);
    return { empty, groups, version: strOrNull(snapshot && snapshot.version) };
  }

  // rewriting the same text on every tick would drop the reader's selection
  function write(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function createInfoPage(opts = {}) {
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const win = opts.window || root;
    const container = opts.container || (doc && doc.getElementById('page-info'));
    if (!container) throw new TypeError('createInfoPage requires a container element');
    const t = opts.t || (win && win.t) || ((key) => key);
    const rog = opts.rog || (win && win.rog) || {};

    let lastSnapshot = opts.snapshot || null;
    let asked = false;
    let destroyed = false;
    const sources = {
      drivers: { call: 'getDrivers', card: 'software', data: null, failed: false, busy: false, retrying: false },
      displays: { call: 'listDisplays', card: 'displays', data: null, failed: false, busy: false, retrying: false },
    };

    const card = (name, source, extra = '') => `<section class="v25-card" data-v25-info="card-${name}">`
      + `<div><h2 class="v25-ch" tabindex="-1" data-v25-info="head-${name}"></h2>`
      + (source ? `<div class="v25-lb" role="status" data-v25-info-error="${source}"></div>` : '')
      + '</div>'
      + (source ? `<div hidden><button type="button" class="v25-btn" data-v25-info-retry="${source}">${t('info.retry')}</button></div>` : '')
      + `<dl class="v25-kv-list" data-v25-info="list-${name}"></dl>`
      + extra
      + '</section>';
    const column = (cards) => `<div class="v25-split-main" style="flex-basis:340px">${cards}</div>`;

    // every text is written with textContent by render(), so the markup holds no strings
    container.innerHTML = '<header class="v25-page-head">'
      + '<h1 class="v25-page-title" data-v25-info="title"></h1>'
      + '<span class="v25-page-sub" data-v25-info="sub"></span>'
      + '</header>'
      // the app turns text selection off; serials and versions are there to be copied
      + '<div class="v25-split" style="user-select:text">'
      + column(card('machine') + card('software', 'drivers')
        + card('displays', 'displays', '<div class="v25-lb" data-v25-info="scaled"></div>'))
      + column(card('age') + card('usage') + card('battery'))
      + '</div>';

    const refs = {};
    for (const el of container.querySelectorAll('[data-v25-info]')) {
      refs[el.getAttribute('data-v25-info')] = el;
    }
    for (const [name, source] of Object.entries(sources)) {
      source.error = container.querySelector(`[data-v25-info-error="${name}"]`);
      source.button = container.querySelector(`[data-v25-info-retry="${name}"]`);
      source.button.addEventListener('click', () => {
        if (source.busy) return;
        source.retrying = true;
        read(name);
      });
    }

    const nodes = new Map(); // list name -> (row key -> element)

    /* Rows keep their element from one render to the next; only what changed is touched. */
    function syncRows(name, items) {
      const list = refs[`list-${name}`];
      const before = nodes.get(name) || new Map();
      const after = new Map();
      items.forEach((item, i) => {
        const seen = `${item.id} ${item.device || ''}`;
        let key = seen;
        for (let n = 1; after.has(key); n += 1) key = `${seen} ${n}`;
        let row = before.get(key);
        if (!row) {
          row = doc.createElement('div');
          row.className = 'v25-kv-row';
          row.setAttribute('data-v25-info-row', item.id);
          row.innerHTML = ROW;
        }
        after.set(key, row);
        for (const part of ['label', 'note', 'meta', 'value']) {
          const el = row.querySelector(`[data-v25-info-${part}]`);
          const text = item[part] || '';
          write(el, text);
          el.hidden = !text;
        }
        if (list.children[i] !== row) list.insertBefore(row, list.children[i] || null);
      });
      for (const [key, row] of before) if (!after.has(key)) row.remove();
      nodes.set(name, after);
    }

    function factRow(fact) {
      const note = fact.id === 'system_boot_hours' ? t('prov.note.journal_retained_includes_sleep') : fact.note;
      const meta = [
        fact.confLabel,
        fact.ago,
        fact.stale ? t('prov.stale') : '',
        fact.source ? t('prov.source', { source: fact.source }) : '',
      ].filter(Boolean).join(' · ');
      return { id: fact.id, device: fact.device, label: fact.label, value: fact.value, note, meta };
    }

    function driverRows() {
      const data = sources.drivers.data || {};
      return (data.drivers || []).filter(Boolean).map((d) => {
        const driver = strOrNull(d.driver);
        return {
          id: 'driver',
          label: strOrNull(d.device) || DASH,
          value: driver ? [driver, strOrNull(d.version)].filter(Boolean).join(' ') : t('info.no_driver'),
        };
      });
    }

    function displayRows() {
      const data = sources.displays.data || {};
      const rows = (data.displays || []).filter(Boolean).map((d, i) => {
        const width = Math.round(d.width);
        const height = Math.round(d.height);
        return {
          id: 'display',
          label: strOrNull(d.name) || t('info.screen', { n: i + 1 }),
          value: width > 0 && height > 0 ? `${width} × ${height}` : DASH,
        };
      });
      return rows.length ? rows : [{ id: 'display', label: t('info.size'), value: DASH }];
    }

    function render() {
      const model = extractInfoModel(lastSnapshot, t);
      write(refs.title, t('v25.page.info'));
      write(refs.sub, t('v25.page.info_sub'));

      for (const [group, never] of Object.entries(GROUP_NEVER)) {
        const found = model.groups.find((g) => g.id === group);
        const items = found ? found.rows.map(factRow) : [];
        if (never) {
          items.push({
            id: never,
            label: t(`info.${never}`),
            value: t('prov.conf.not_exposed'),
            note: t(`info.${never}_why`),
          });
        }
        write(refs[`head-${group}`], t(`prov.group.${group}`));
        refs[`card-${group}`].hidden = !items.length;
        syncRows(group, items);
      }

      const inventory = sources.drivers.data || {};
      const distro = inventory.distro || {};
      const kernel = inventory.kernel || {};
      write(refs['head-software'], t('info.software'));
      syncRows('software', [
        { id: 'version', label: t('info.version'), value: model.version || DASH },
        { id: 'distro', label: t('info.distro'), value: strOrNull(distro.name) || strOrNull(distro.id) || DASH },
        { id: 'kernel', label: t('info.kernel'), value: strOrNull(kernel.release) || DASH },
        ...driverRows(),
      ]);

      write(refs['head-displays'], t('info.displays'));
      write(refs.scaled, t('info.scaled'));
      syncRows('displays', displayRows());

      for (const [name, source] of Object.entries(sources)) {
        write(source.error, source.failed ? t(`info.${name}_error`) : '');
        source.button.parentNode.hidden = !(source.failed || source.retrying);
        source.button.setAttribute('aria-disabled', String(source.busy));
        write(source.button, t(source.retrying ? 'info.reading' : 'info.retry'));
      }
    }

    /* One read of one source; a missing call, a throw and a bad reply all count as failed. */
    async function read(name) {
      const source = sources[name];
      source.busy = true;
      source.failed = false;
      render();
      let reply = null;
      try {
        reply = await rog[source.call]();
      } catch (_) { /* shown as a failed read, without internal detail */ }
      if (destroyed) return;
      const ok = Boolean(reply) && reply.ok !== false && Array.isArray(reply[name]);
      if (ok) source.data = reply;
      // the button is about to go: keep the keyboard where the person was
      if (ok && doc.activeElement === source.button) refs[`head-${source.card}`].focus();
      source.busy = false;
      source.retrying = false;
      source.failed = !ok;
      render();
    }

    function update(snapshot) {
      if (destroyed) return;
      lastSnapshot = snapshot || null;
      render();
      // fixed pages are mounted hidden: nothing is asked for until this one is on screen
      // ponytail: read once; a screen plugged in later shows after the app restarts
      if (!asked && !container.hidden) {
        asked = true;
        read('drivers');
        read('displays');
      }
    }

    update(lastSnapshot);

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

  const api = { extractInfoModel, createInfoPage };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogV25PageInfo = api;
})(typeof window !== 'undefined' ? window : null);
