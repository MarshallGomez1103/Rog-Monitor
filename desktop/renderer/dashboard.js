/* ROG Monitor — tablero arrastrable tipo sticky-notes (v10, dueño: Agente A3).
 * Reordenar/ocultar/renumerar los bloques [data-block], persistir en
 * localStorage['dashboardLayout']. Se carga DESPUÉS de app.js.
 * Contrato en docs/build-spec-v10.md §A3.
 *
 * UX de arrastre:
 *   - Dos columnas (col-left / col-right) con los bloques actuales.
 *   - El handle (≡) aparece al hacer hover sobre el bloque.
 *   - Arrastrando con el handle se puede reordenar dentro de una columna
 *     O mover a la otra columna: el indicador de inserción sigue al cursor.
 *   - Al soltar, el bloque se inserta antes del bloque más cercano al cursor.
 *   - Grid-snap natural del flujo de documento (flex column → sin posiciones absolutas).
 *
 * Contrato con widget-states.js:
 *   - NO duplicamos el suscriptor onStats; widget-states.js tiene el suyo.
 *   - Los 4 estados (data-state) siguen funcionando porque solo movemos el
 *     elemento DOM completo — los overlays skeleton/empty/error van con él.
 */

(function () {
  'use strict';

  /* ---- i18n seguro ---- */
  const t = (key, fb) => {
    const value = window.t ? window.t(key) : key;
    return value && value !== key ? value : (fb || key);
  };

  /* Registrar nuestras claves */
  if (window.i18n && window.i18n.register) {
    window.i18n.register({
      es: {
        'dash.handle_title':    'Arrastrar para mover',
        'dash.hide_title':      'Ocultar este bloque',
        'dash.panel_title':     'Configuración del tablero',
        'dash.panel_sub':       'Activa o desactiva bloques y restáblece el orden original.',
        'dash.reset_btn':       'Restablecer tablero',
        'dash.show_hidden':     'Bloques ocultos',
        'dash.no_hidden':       'Todos los bloques están visibles.',
        'dash.close':           'Cerrar',
        'dash.btn_topbar':      'TABLERO',
        'dash.col_left':        'Columna izquierda',
        'dash.col_right':       'Columna derecha',
        'dash.drag_here':       'Suelta aquí',
        'dash.edit_on':         'MODO EDICIÓN: ACTIVO',
        'dash.edit_off':        'MODO EDICIÓN',
        'dash.edit_title_on':   'Modo edición activo: arrastra, oculta o reordena bloques. Clic para salir.',
        'dash.edit_title_off':  'Activa el modo edición para poder arrastrar/ocultar/reordenar bloques.',
        'dash.show_btn':        '+ Mostrar',
      },
      en: {
        'dash.handle_title':    'Drag to move',
        'dash.hide_title':      'Hide this block',
        'dash.panel_title':     'Dashboard settings',
        'dash.panel_sub':       'Show or hide blocks and reset to default order.',
        'dash.reset_btn':       'Reset dashboard',
        'dash.show_hidden':     'Hidden blocks',
        'dash.no_hidden':       'All blocks are visible.',
        'dash.close':           'Close',
        'dash.btn_topbar':      'LAYOUT',
        'dash.col_left':        'Left column',
        'dash.col_right':       'Right column',
        'dash.drag_here':       'Drop here',
        'dash.edit_on':         'EDIT MODE: ON',
        'dash.edit_off':        'EDIT MODE',
        'dash.edit_title_on':   'Edit mode active: drag, hide or reorder blocks. Click to exit.',
        'dash.edit_title_off':  'Turn on edit mode to drag/hide/reorder blocks.',
        'dash.show_btn':        '+ Show',
      },
      fr: {
        'dash.handle_title':    'Faire glisser pour déplacer',
        'dash.hide_title':      'Masquer ce bloc',
        'dash.panel_title':     'Paramètres du tableau',
        'dash.panel_sub':       'Afficher ou masquer des blocs et rétablir l\'ordre par défaut.',
        'dash.reset_btn':       'Réinitialiser le tableau',
        'dash.show_hidden':     'Blocs masqués',
        'dash.no_hidden':       'Tous les blocs sont visibles.',
        'dash.close':           'Fermer',
        'dash.btn_topbar':      'MISE EN PAGE',
        'dash.col_left':        'Colonne gauche',
        'dash.col_right':       'Colonne droite',
        'dash.drag_here':       'Déposez ici',
        'dash.edit_on':         'MODE ÉDITION : ACTIF',
        'dash.edit_off':        'MODE ÉDITION',
        'dash.edit_title_on':   'Mode édition actif : faites glisser, masquez ou réordonnez les blocs. Cliquez pour sortir.',
        'dash.edit_title_off':  'Activez le mode édition pour glisser/masquer/réordonner les blocs.',
        'dash.show_btn':        '+ Afficher',
      },
      it: {
        'dash.handle_title':    'Trascina per spostare',
        'dash.hide_title':      'Nascondi questo blocco',
        'dash.panel_title':     'Impostazioni dashboard',
        'dash.panel_sub':       'Mostra o nascondi blocchi e ripristina l\'ordine predefinito.',
        'dash.reset_btn':       'Ripristina dashboard',
        'dash.show_hidden':     'Blocchi nascosti',
        'dash.no_hidden':       'Tutti i blocchi sono visibili.',
        'dash.close':           'Chiudi',
        'dash.btn_topbar':      'LAYOUT',
        'dash.col_left':        'Colonna sinistra',
        'dash.col_right':       'Colonna destra',
        'dash.drag_here':       'Rilascia qui',
        'dash.edit_on':         'MODALITÀ MODIFICA: ATTIVA',
        'dash.edit_off':        'MODALITÀ MODIFICA',
        'dash.edit_title_on':   'Modalità modifica attiva: trascina, nascondi o riordina i blocchi. Clic per uscire.',
        'dash.edit_title_off':  'Attiva la modalità modifica per trascinare/nascondere/riordinare i blocchi.',
        'dash.show_btn':        '+ Mostra',
      },
      pt: {
        'dash.handle_title':    'Arrastar para mover',
        'dash.hide_title':      'Ocultar este bloco',
        'dash.panel_title':     'Configurações do painel',
        'dash.panel_sub':       'Mostra ou oculta blocos e repõe a ordem predefinida.',
        'dash.reset_btn':       'Repor painel',
        'dash.show_hidden':     'Blocos ocultos',
        'dash.no_hidden':       'Todos os blocos estão visíveis.',
        'dash.close':           'Fechar',
        'dash.btn_topbar':      'LAYOUT',
        'dash.col_left':        'Coluna esquerda',
        'dash.col_right':       'Coluna direita',
        'dash.drag_here':       'Solta aqui',
        'dash.edit_on':         'MODO EDIÇÃO: ATIVO',
        'dash.edit_off':        'MODO EDIÇÃO',
        'dash.edit_title_on':   'Modo edição ativo: arrasta, oculta ou reordena blocos. Clique para sair.',
        'dash.edit_title_off':  'Ativa o modo edição para arrastar/ocultar/reordenar blocos.',
        'dash.show_btn':        '+ Mostrar',
      },
      zh: {
        'dash.handle_title':    '拖动以移动',
        'dash.hide_title':      '隐藏此区块',
        'dash.panel_title':     '仪表板设置',
        'dash.panel_sub':       '显示或隐藏区块并恢复默认顺序。',
        'dash.reset_btn':       '重置仪表板',
        'dash.show_hidden':     '隐藏的区块',
        'dash.no_hidden':       '所有区块均可见。',
        'dash.close':           '关闭',
        'dash.btn_topbar':      '布局',
        'dash.col_left':        '左列',
        'dash.col_right':       '右列',
        'dash.drag_here':       '放在这里',
        'dash.edit_on':         '编辑模式：开启',
        'dash.edit_off':        '编辑模式',
        'dash.edit_title_on':   '编辑模式已开启：拖动、隐藏或重新排序区块。点击退出。',
        'dash.edit_title_off':  '开启编辑模式以拖动/隐藏/重新排序区块。',
        'dash.show_btn':        '+ 显示',
      },
      ja: {
        'dash.handle_title':    'ドラッグして移動',
        'dash.hide_title':      'このブロックを非表示',
        'dash.panel_title':     'ダッシュボード設定',
        'dash.panel_sub':       'ブロックの表示/非表示と既定順へのリセット。',
        'dash.reset_btn':       'ダッシュボードをリセット',
        'dash.show_hidden':     '非表示のブロック',
        'dash.no_hidden':       'すべてのブロックが表示されています。',
        'dash.close':           '閉じる',
        'dash.btn_topbar':      'レイアウト',
        'dash.col_left':        '左列',
        'dash.col_right':       '右列',
        'dash.drag_here':       'ここにドロップ',
        'dash.edit_on':         '編集モード: オン',
        'dash.edit_off':        '編集モード',
        'dash.edit_title_on':   '編集モード中: ブロックをドラッグ、非表示、並べ替えできます。クリックで終了。',
        'dash.edit_title_off':  '編集モードをオンにしてブロックをドラッグ/非表示/並べ替えします。',
        'dash.show_btn':        '+ 表示',
      },
      ko: {
        'dash.handle_title':    '드래그하여 이동',
        'dash.hide_title':      '이 블록 숨기기',
        'dash.panel_title':     '대시보드 설정',
        'dash.panel_sub':       '블록을 표시/숨기고 기본 순서로 되돌립니다.',
        'dash.reset_btn':       '대시보드 초기화',
        'dash.show_hidden':     '숨겨진 블록',
        'dash.no_hidden':       '모든 블록이 표시됩니다.',
        'dash.close':           '닫기',
        'dash.btn_topbar':      '레이아웃',
        'dash.col_left':        '왼쪽 열',
        'dash.col_right':       '오른쪽 열',
        'dash.drag_here':       '여기에 놓기',
        'dash.edit_on':         '편집 모드: 켜짐',
        'dash.edit_off':        '편집 모드',
        'dash.edit_title_on':   '편집 모드 활성: 블록을 드래그, 숨김 또는 재정렬합니다. 클릭하여 종료.',
        'dash.edit_title_off':  '편집 모드를 켜서 블록을 드래그/숨김/재정렬하세요.',
        'dash.show_btn':        '+ 표시',
      },
    });
  }

  /* ---- constantes ---- */
  const STORAGE_KEY = 'dashboardLayout';
  const EDIT_MODE_KEY = 'dashboardEditMode';

  /* Orden y columna por defecto (data-block → columna) */
  // Izquierda = hardware + iluminación; derecha = datos/listas. El hueco de abajo
  // se cierra por CSS dejando que el último bloque de cada columna llene su altura
  // (ver style.css main/.col), no moviendo bloques de columna.
  const DEFAULT_ORDER = [
    { key: 'cpu',     col: 'left'  },
    { key: 'gpu',     col: 'left'  },
    { key: 'fans',    col: 'left'  },
    { key: 'aura',    col: 'left'  },
    { key: 'history', col: 'right' },
    { key: 'bench',   col: 'right' },
    { key: 'system',  col: 'right' },
    { key: 'battery', col: 'right' },
    { key: 'disks',   col: 'right' },
    { key: 'events',  col: 'right' },
    { key: 'procs',   col: 'right' },
  ];

  /* Títulos legibles por bloque (para el panel de configuración) */
  const BLOCK_LABEL_KEYS = {
    cpu:     'block.cpu',
    gpu:     'block.gpu',
    fans:    'block.fans',
    aura:    'block.aura',
    history: 'block.history',
    bench:   'block.bench_session',
    system:  'block.system',
    battery: 'block.battery',
    disks:   'disks.title',
    events:  'block.events',
    procs:   'block.procs',
  };

  /* ---- estado ---- */
  let layout = { order: DEFAULT_ORDER.map((d) => ({ ...d })), hidden: new Set() };
  let dragSrc = null;          // article siendo arrastrado
  let dropIndicator = null;    // div línea de inserción
  let editMode = false;        // true: se puede arrastrar/ocultar/reordenar
  let dashboardSaveTimer = null;
  let pendingDashboardPatch = {};

  /* ---- modo edición: persistencia ---- */
  function loadEditMode() {
    const cfg = window.rogPrefs?.get();
    if (typeof cfg?.dashboard_edit_mode === 'boolean') return cfg.dashboard_edit_mode;
    try { return localStorage.getItem(EDIT_MODE_KEY) === '1'; }
    catch (_) { return false; }
  }

  function saveEditMode() {
    try { localStorage.setItem(EDIT_MODE_KEY, editMode ? '1' : '0'); }
    catch (_) { /* ignorar */ }
    scheduleDashboardSave({ dashboard_edit_mode: editMode });
  }

  /* ---- persistencia ---- */
  // ponytail: corrección única de columnas. La V1 (battery/disks a la izquierda) fue
  // un error; esta V2 reasigna las columnas al default bueno una sola vez para deshacerla
  // en instalaciones que ya la aplicaron. (Sobrescribe columnas movidas a mano: aceptable
  // por ser un parche puntual; el orden dentro de cada columna se conserva.)
  const COLS_RESET_KEY = 'dashboardLayout.colsResetV2';
  function normalizeSavedLayout(raw, applyColumnReset = false) {
    if (!raw || !Array.isArray(raw.order) || !Array.isArray(raw.hidden)) return null;
    let order = raw.order
      .filter((o) => o && typeof o.key === 'string' && (o.col === 'left' || o.col === 'right'))
      .map((o) => ({ key: o.key, col: o.col }));
    if (applyColumnReset && !localStorage.getItem(COLS_RESET_KEY)) {
      const colByKey = Object.fromEntries(DEFAULT_ORDER.map((d) => [d.key, d.col]));
      order = order.map((o) => (colByKey[o.key] ? { ...o, col: colByKey[o.key] } : o));
      try { localStorage.setItem(COLS_RESET_KEY, '1'); } catch (_) {}
    }
    return { order, hidden: new Set(raw.hidden.filter((k) => typeof k === 'string')) };
  }

  function loadLayout() {
    const cfgLayout = normalizeSavedLayout(window.rogPrefs?.get()?.dashboard_layout, false);
    if (cfgLayout) return cfgLayout;
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
      const localLayout = normalizeSavedLayout(raw, true);
      if (localLayout) return localLayout;
    } catch (_) { /* ignorar */ }
    return { order: DEFAULT_ORDER.map((d) => ({ ...d })), hidden: new Set() };
  }

  function layoutPayload() {
    return {
      order: layout.order,
      hidden: [...layout.hidden],
    };
  }

  function scheduleDashboardSave(patch) {
    pendingDashboardPatch = { ...pendingDashboardPatch, ...patch };
    clearTimeout(dashboardSaveTimer);
    dashboardSaveTimer = setTimeout(() => {
      const payload = pendingDashboardPatch;
      pendingDashboardPatch = {};
      if (window.rogPrefs?.save) window.rogPrefs.save(payload).catch(() => {});
    }, 350);
  }

  function saveLayout() {
    const payload = layoutPayload();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    scheduleDashboardSave({ dashboard_layout: payload });
  }

  /* ---- DOM helpers ---- */
  function mainEl() {
    return document.querySelector('main');
  }

  function colEl(side) {
    return document.querySelector(side === 'left' ? '.col-left' : '.col-right');
  }

  function blockEl(key) {
    return document.querySelector(`[data-block="${key}"]`);
  }

  /* ---- renumeración ---- */
  function renumber() {
    /* Recorre el orden actual; solo los visibles reciben número consecutivo */
    let n = 0;
    layout.order.forEach(({ key }) => {
      const el = blockEl(key);
      if (!el) return;
      const numEl = el.querySelector('h2 > i.dash-num');
      if (layout.hidden.has(key)) {
        /* oculto: sin número */
        if (numEl) numEl.textContent = '';
      } else {
        n++;
        const pad = n < 10 ? '0' + n : String(n);
        if (numEl) numEl.textContent = pad;
      }
    });
  }

  /* ---- inyectar controles a cada bloque ---- */
  function injectBlockControls() {
    document.querySelectorAll('[data-block]').forEach((art) => {
      /* Evitar doble inyección */
      if (art.querySelector('.dash-handle')) return;

      const key = art.dataset.block;
      const h2 = art.querySelector('h2');
      if (!h2) return;

      /* Envolver el número en <i class="dash-num"> si ya existe un <i> */
      const existingI = h2.querySelector('i');
      if (existingI && !existingI.classList.contains('dash-num')) {
        existingI.classList.add('dash-num');
      } else if (!existingI) {
        /* Crear el <i> si no existe */
        const iEl = document.createElement('i');
        iEl.className = 'dash-num';
        h2.insertBefore(iEl, h2.firstChild);
      }

      /* Handle de arrastre (≡) */
      const handle = document.createElement('span');
      handle.className = 'dash-handle';
      handle.setAttribute('title', t('dash.handle_title', 'Arrastrar para mover'));
      handle.setAttribute('aria-label', t('dash.handle_title', 'Arrastrar para mover'));
      handle.innerHTML = '&#9776;'; /* ≡ */
      handle.addEventListener('mousedown', () => {
        if (!editMode) return; // sin modo edición, el handle no arrastra nada
        art.draggable = true;
      });

      /* Botón ocultar (×) */
      const hideBtn = document.createElement('button');
      hideBtn.className = 'dash-hide-btn';
      hideBtn.setAttribute('title', t('dash.hide_title', 'Ocultar este bloque'));
      hideBtn.setAttribute('aria-label', t('dash.hide_title', 'Ocultar este bloque'));
      hideBtn.innerHTML = '&#10005;'; /* × */
      hideBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!editMode) return;
        hideBlock(key);
      });

      /* Controles contenedor */
      const ctrl = document.createElement('div');
      ctrl.className = 'dash-block-ctrl';
      ctrl.appendChild(handle);
      ctrl.appendChild(hideBtn);
      art.appendChild(ctrl);
    });
  }

  /* ---- aplicar layout al DOM ---- */
  function applyLayout() {
    const leftCol  = colEl('left');
    const rightCol = colEl('right');
    if (!leftCol || !rightCol) return;

    /* Manejar el <div class="split"> que contiene events+procs */
    let splitDiv = rightCol.querySelector('.split');

    layout.order.forEach(({ key, col }) => {
      const el = blockEl(key);
      if (!el) return;

      const target = col === 'left' ? leftCol : rightCol;

      /* Mover el bloque al contenedor correcto (si no está ya ahí) */
      if (el.parentElement !== target) {
        /* Si el bloque estaba en split, el split se queda en right */
        target.appendChild(el);
      } else {
        /* Ya en el contenedor correcto: reordenar al final */
        target.appendChild(el);
      }

      /* Visibilidad */
      el.classList.toggle('dash-hidden', layout.hidden.has(key));
    });

    /* Eliminar el split vacío o recrearlo si es necesario para events+procs */
    manageSplitDiv(rightCol, splitDiv);

    renumber();
    updateConfigPanel();
    relayout();
  }

  /* El split-div contenía events y procs en la columna derecha.
   * Si ambos están en right, los envolvemos en el split (maqueta original).
   * Si uno se movió a left, el split se disuelve y cada uno queda suelto en right. */
  function manageSplitDiv(rightCol, splitDiv) {
    const eventsEl = blockEl('events');
    const procsEl  = blockEl('procs');
    const leftCol  = colEl('left');

    /* ¿En qué columna están según el layout? */
    const eventsInRight = eventsEl && layout.order.find((o) => o.key === 'events')?.col === 'right';
    const procsInRight  = procsEl  && layout.order.find((o) => o.key === 'procs')?.col  === 'right';

    if (eventsInRight && procsInRight) {
      /* Ambos en right → envolver en split */
      if (!splitDiv || !splitDiv.parentElement) {
        splitDiv = document.createElement('div');
        splitDiv.className = 'split';
        rightCol.appendChild(splitDiv);
      }
      /* Moverlos dentro del split en el orden correcto */
      const evIdx = layout.order.findIndex((o) => o.key === 'events');
      const prIdx = layout.order.findIndex((o) => o.key === 'procs');
      if (evIdx < prIdx) {
        splitDiv.appendChild(eventsEl);
        splitDiv.appendChild(procsEl);
      } else {
        splitDiv.appendChild(procsEl);
        splitDiv.appendChild(eventsEl);
      }
      /* El split va al final de rightCol (los bloques ya están antes) */
      rightCol.appendChild(splitDiv);
    } else {
      /* Al menos uno en left → disolver split */
      if (splitDiv && splitDiv.parentElement) {
        /* Sacar del split hacia la columna correcta */
        if (eventsEl && eventsEl.parentElement === splitDiv) {
          const targetCol = eventsInRight ? rightCol : leftCol;
          targetCol.appendChild(eventsEl);
        }
        if (procsEl && procsEl.parentElement === splitDiv) {
          const targetCol = procsInRight ? rightCol : leftCol;
          targetCol.appendChild(procsEl);
        }
        if (!splitDiv.children.length) {
          splitDiv.remove();
        }
      }
    }
  }

  /* ---- dashboard that uses the space (roadmap "Smarter, space-aware layout") ----
   * The model (how many tracks, where each card goes) is in layout-pack.js. Here it is only
   * measured and applied, with a CSS grid of thin rows (main.dash-packed in style.css).
   * When it relayouts: when the width of <main> changes (debounced), the order, the hidden cards,
   * the theme/language, a block's state (empty ↔ with data) or when a card grows
   * beyond its slot. NEVER on every 1 s refresh: if a card shrinks or grows within
   * its slot nothing moves (min-height reserves its space). */
  const RESIZE_DEBOUNCE_MS = 120;
  const allocated = new Map(); // article -> alto reservado (px)
  let relayoutTimer = null;
  let relayoutFrame = 0;
  let packReady = false;
  let lastChoice = null; // { nMax, n, wide, tracks: { key: track } } of the last relayout
  let keepPending = true; // the pending relayout only comes from cards that grow

  /* Empty space inside a card beyond its padding (above its first painted content and
     below its last), measured like scripts/layout-gaps.mjs does: text lines, replaced
     elements and leaves that paint a background or border. layout-pack.js adds it to the
     gaps it scores, so a card with a centered empty state is not put under a stretched one. */
  const PAINTED_TAGS = new Set(['CANVAS', 'SVG', 'IMG', 'INPUT', 'SELECT', 'BUTTON', 'PROGRESS', 'METER', 'TEXTAREA']);
  function cardBlank(el, pack) {
    if (!pack.blankEdges || typeof el.checkVisibility !== 'function') return { top: 0, bottom: 0 };
    const visibleEl = (n) => n.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const rects = [];
    const add = (r) => { if (r.width > 0 && r.height > 0) rects.push({ top: r.top, bottom: r.bottom }); };
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim() || !n.parentElement || !visibleEl(n.parentElement)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) add(r);
    }
    for (const leaf of el.querySelectorAll('*')) {
      const replaced = PAINTED_TAGS.has(leaf.tagName.toUpperCase());
      if (!replaced && leaf.children.length) continue;
      if (!visibleEl(leaf)) continue;
      if (!replaced && !leaf.textContent.trim()) {
        const st = getComputedStyle(leaf);
        const bg = st.backgroundColor;
        const paints = (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg))
          || parseFloat(st.borderTopWidth) > 0 || parseFloat(st.borderBottomWidth) > 0;
        if (!paints) continue;
      }
      add(leaf.getBoundingClientRect());
    }
    const cs = getComputedStyle(el);
    return pack.blankEdges(el.getBoundingClientRect(), rects,
      { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 });
  }

  /* keep: a card grew (new data): the tracks, the wide cards and each card's track from
     the last choice are kept so the dashboard's shape does not change; only the
     cards below move down. If the set of cards changed, layout-pack ignores what is fixed. */
  function relayout(opts) {
    const keep = !!(opts && opts.keep) && keepPending;
    keepPending = true;
    const pack = window.RogLayoutPack;
    const main = mainEl();
    clearTimeout(relayoutTimer);
    relayoutTimer = null;
    if (relayoutFrame) { cancelAnimationFrame(relayoutFrame); relayoutFrame = 0; }
    if (!pack || !main || !packReady) return;
    main.classList.add('dash-packed');
    const unit = pack.DEFAULTS.unit;
    main.style.setProperty('--dash-unit', unit + 'px');
    const cs = getComputedStyle(main);
    const gap = parseFloat(cs.columnGap) || pack.DEFAULTS.gap;
    const width = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const nMax = pack.trackCount(width, { gap });
    const visible = layout.order.filter(({ key }) => blockEl(key) && !layout.hidden.has(key));

    /* Measures the cards with n tracks (final width, no reserved height → natural height) and
       places them. A single reflow per candidate and all before painting: nothing
       intermediate is visible. */
    const tryTracks = ({ n, wide }) => {
      main.style.setProperty('--dash-tracks', String(n));
      const tw = pack.trackWidth(width, n, gap);
      const items = visible.map(({ key, col }) => {
        const el = blockEl(key);
        const span = pack.spanFor(key, n, tw, wide, gap);
        el.style.gridColumn = `span ${span}`;
        el.style.gridRow = 'auto';
        el.style.minHeight = '';
        return { key, col, span, el };
      });
      // Processes always takes one page of rows (10, filler rows when fewer are live, plus the
      // "Show 10 more" row), so its measured height does not depend on the live process count.
      items.forEach((it) => {
        it.h = it.el.getBoundingClientRect().height;
        const blank = cardBlank(it.el, pack);
        it.blankTop = blank.top;
        it.blankBottom = blank.bottom;
      });
      const fixed = keep && lastChoice && lastChoice.n === n ? lastChoice.tracks : null;
      return { n, wide, items, res: pack.pack(items, n, { gap, unit, fixed }) };
    };
    /* A few variants (tracks and wide cards) are tried and layout-pack.js picks one
       (choose: no large empty stretches and as low as possible). Only happens when the
       size/order/hidden cards change, never on the 1 s refresh. */
    const cands = (keep ? pack.candidatesKeeping(nMax, lastChoice) : pack.candidates(nMax)).map((c) => {
      const cand = tryTracks(c);
      cand.score = pack.score(cand.res);
      cand.rows = cand.res.rows;
      return cand;
    });
    let best = pack.choose(cands);
    const last = cands[cands.length - 1];
    // The last one measured may not be the chosen one: go back to its widths (and heights).
    if (best !== last) best = tryTracks(best);
    const { n, items, res } = best;
    const tracks = {};
    items.forEach((it) => { tracks[it.key] = res.place[it.key].track; });
    lastChoice = { nMax, n, wide: best.wide, tracks };
    main.style.setProperty('--dash-tracks', String(n));
    main.dataset.tracks = String(n);
    main.dataset.wide = best.wide && n >= 3 ? '1' : '0';
    main.dataset.relayouts = String((Number(main.dataset.relayouts) || 0) + 1); // e2e: estabilidad
    allocated.clear();
    items.forEach((it) => {
      const p = res.place[it.key];
      const boxU = p.hU + p.extraU;
      it.el.style.gridColumn = `${p.track + 1} / span ${p.span}`;
      it.el.style.gridRow = `${p.top + 1} / span ${boxU + res.gapU}`;
      it.el.style.minHeight = (boxU * res.unit) + 'px';
      allocated.set(it.el, boxU * res.unit);
    });
  }

  /* delay 0 = on the next frame (a card no longer fits); otherwise, debounced. */
  function scheduleRelayout(delay) {
    if (!packReady) return;
    if (!delay) {
      if (!relayoutFrame) relayoutFrame = requestAnimationFrame(() => { relayoutFrame = 0; relayout({ keep: true }); });
      return;
    }
    keepPending = false; // size/order/state: full choice even if the frame comes first
    clearTimeout(relayoutTimer);
    relayoutTimer = setTimeout(relayout, delay);
  }

  function initSpaceAware() {
    const pack = window.RogLayoutPack;
    const main = mainEl();
    if (!pack || !main) return; // without the model the two-column CSS layout stays
    packReady = true;
    const blocks = [...main.querySelectorAll('[data-block]')];
    if (typeof ResizeObserver === 'function') {
      let lastWidth = main.clientWidth;
      new ResizeObserver(() => {
        const w = main.clientWidth;
        if (Math.abs(w - lastWidth) < 1) return; // only the width changes the layout
        lastWidth = w;
        scheduleRelayout(RESIZE_DEBOUNCE_MS);
      }).observe(main);
      const roBlocks = new ResizeObserver((entries) => {
        for (const e of entries) {
          const alloc = allocated.get(e.target);
          if (alloc === undefined) continue; // hidden or not placed yet
          if (pack.onResize(e.target.getBoundingClientRect().height, alloc) === 'relayout') {
            scheduleRelayout(0);
            return;
          }
        }
      });
      blocks.forEach((b) => roBlocks.observe(b));
    } else {
      window.addEventListener('resize', () => scheduleRelayout(RESIZE_DEBOUNCE_MS));
    }
    /* empty ↔ with data changes the height a lot (also when shrinking, which the RO does not report) */
    const stateMo = new MutationObserver((recs) => {
      if (recs.some((r) => r.target.getAttribute(r.attributeName) !== r.oldValue)) scheduleRelayout(60);
    });
    blocks.forEach((b) => stateMo.observe(b, { attributes: true, attributeFilter: ['data-state'], attributeOldValue: true }));
    new MutationObserver((recs) => {
      if (recs.some((r) => r.target.getAttribute(r.attributeName) !== r.oldValue)) scheduleRelayout(60);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-mode', 'lang'], attributeOldValue: true });
    relayout();
  }

  /* ---- ocultar / mostrar ---- */
  function hideBlock(key) {
    layout.hidden.add(key);
    saveLayout();
    applyLayout();
    renumber();
    updateConfigPanel();
  }

  function showBlock(key) {
    layout.hidden.delete(key);
    saveLayout();
    applyLayout();
    renumber();
    updateConfigPanel();
  }

  /* ---- restablecer ---- */
  function resetLayout() {
    layout = { order: DEFAULT_ORDER.map((d) => ({ ...d })), hidden: new Set() };
    saveLayout();
    applyLayout();
    renumber();
    updateConfigPanel();
    if (typeof toast === 'function') {
      toast('Tablero restablecido');
    }
  }

  /* ---- drag & drop ---- */
  function initDragAndDrop() {
    /* Indicador visual de inserción */
    dropIndicator = document.createElement('div');
    dropIndicator.className = 'dash-drop-indicator';
    dropIndicator.style.display = 'none';
    document.body.appendChild(dropIndicator);

    document.querySelectorAll('[data-block]').forEach((art) => {
      art.addEventListener('dragstart', onDragStart);
      art.addEventListener('dragend',   onDragEnd);
    });

    /* v23: the cards are placed in a single grid (layout-pack.js); the target is
       looked up in <main> by 2D proximity, not by column. */
    const main = mainEl();
    if (main) {
      main.addEventListener('dragover',  onDragOver);
      main.addEventListener('drop',      onDrop);
      main.addEventListener('dragleave', onDragLeave);
    }
  }

  function onDragStart(e) {
    if (!editMode) { e.preventDefault(); return; }
    dragSrc = this;
    dragSrc.classList.add('dash-dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragSrc.dataset.block);

    /* Imagen fantasma personalizada: el bloque mismo pero con opacidad */
    try {
      e.dataTransfer.setDragImage(dragSrc, 24, 24);
    } catch (_) { /* ignorar en navegadores que no lo soportan */ }
  }

  function onDragEnd() {
    if (dragSrc) {
      dragSrc.classList.remove('dash-dragging');
      dragSrc.draggable = false;
      dragSrc = null;
    }
    hideDropIndicator();
    document.querySelectorAll('[data-block]').forEach((a) =>
      a.classList.remove('dash-drag-over'));
  }

  /* Visible card closest to the cursor (distance to the rectangle) and whether it is dropped
     before or after it (top/bottom half). */
  function dropTarget(e) {
    const blocks = [...document.querySelectorAll('main [data-block]:not(.dash-dragging):not(.dash-hidden)')];
    let best = null;
    let bestD = Infinity;
    blocks.forEach((el) => {
      const r = el.getBoundingClientRect();
      const dx = Math.max(r.left - e.clientX, 0, e.clientX - r.right);
      const dy = Math.max(r.top - e.clientY, 0, e.clientY - r.bottom);
      const d = Math.hypot(dx, dy);
      if (d < bestD) { bestD = d; best = { el, rect: r }; }
    });
    if (!best) return null;
    best.after = e.clientY > best.rect.top + best.rect.height / 2;
    return best;
  }

  function onDragOver(e) {
    if (!dragSrc) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const tg = dropTarget(e);
    if (tg) showDropIndicator(tg.rect, tg.after);
    else hideDropIndicator();
  }

  function onDragLeave(e) {
    /* Only hide if we really left <main> (not towards a child) */
    if (!this.contains(e.relatedTarget)) hideDropIndicator();
  }

  function onDrop(e) {
    e.preventDefault();
    if (!dragSrc) return;
    const srcKey = dragSrc.dataset.block;
    const tg = dropTarget(e);
    const move = window.RogLayoutPack && window.RogLayoutPack.moveBlock;
    if (move) {
      layout.order = move(layout.order, srcKey, tg ? tg.el.dataset.block : null, tg ? tg.after : true);
    }
    saveLayout();
    applyLayout();
    hideDropIndicator();
  }

  /* Insertion line above (or below) the target card. The indicator is position:fixed:
     viewport coordinates. */
  function showDropIndicator(rect, after) {
    if (!dropIndicator) return;
    dropIndicator.style.display = 'block';
    dropIndicator.style.top   = ((after ? rect.bottom : rect.top) - 2) + 'px';
    dropIndicator.style.left  = rect.left + 'px';
    dropIndicator.style.width = rect.width + 'px';
  }

  function hideDropIndicator() {
    if (dropIndicator) dropIndicator.style.display = 'none';
    document.querySelectorAll('.col-left, .col-right').forEach((c) =>
      delete c.dataset.dropTarget);
  }

  /* ---- panel de configuración del tablero ---- */
  function buildConfigPanel() {
    /* Buscar o crear el modal #dashboard-modal */
    let modal = document.getElementById('dashboard-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'dashboard-modal';
      modal.className = 'modal hidden';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'dash-panel-title');
      modal.innerHTML = `
        <div class="modal-card">
          <h3 id="dash-panel-title" data-i18n="dash.panel_title">${t('dash.panel_title', 'Configuración del tablero')}</h3>
          <p class="sub" data-i18n="dash.panel_sub">${t('dash.panel_sub', 'Activa o desactiva bloques y restablece el orden original.')}</p>
          <label class="check-row" id="dash-edit-row" for="dash-edit-toggle"
                 title="${t('dash.edit_title_off', 'Activa el modo edición para arrastrar/ocultar/reordenar bloques.')}">
            <input type="checkbox" id="dash-edit-toggle">
            <span id="dash-edit-label" data-i18n="dash.edit_off">${t('dash.edit_off', 'MODO EDICIÓN')}</span>
          </label>
          <div id="dash-config-body"></div>
          <div class="mode-row" style="margin-top:1rem">
            <button class="ghost" id="dash-reset-btn" data-i18n="dash.reset_btn">${t('dash.reset_btn', 'Restablecer tablero')}</button>
            <button class="ghost modal-close" id="dash-config-close" data-i18n="dash.close">${t('dash.close', 'Cerrar')}</button>
          </div>
        </div>`;
      document.body.appendChild(modal);

      /* Cerrar con clic en fondo */
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
      document.getElementById('dash-config-close').addEventListener('click', () =>
        modal.classList.add('hidden'));
      document.getElementById('dash-reset-btn').addEventListener('click', () => {
        resetLayout();
      });
      /* Interruptor de modo edición DENTRO del modal (v16: fusión Layout∪Edit) */
      document.getElementById('dash-edit-toggle').addEventListener('change', (e) => {
        setEditMode(e.target.checked);
      });
    }
    updateConfigPanel();
  }

  function updateConfigPanel() {
    const body = document.getElementById('dash-config-body');
    if (!body) return;

    const hiddenList = layout.order.filter((o) => layout.hidden.has(o.key));

    if (!hiddenList.length) {
      body.innerHTML = `<p class="dim" style="margin:.5rem 0" data-i18n="dash.no_hidden">${t('dash.no_hidden', 'Todos los bloques están visibles.')}</p>`;
      return;
    }

    const title = document.createElement('p');
    title.className = 'sub';
    title.setAttribute('data-i18n', 'dash.show_hidden');
    title.textContent = t('dash.show_hidden', 'Bloques ocultos');

    const list = document.createElement('ul');
    list.className = 'dash-hidden-list';

    hiddenList.forEach(({ key }) => {
      const li = document.createElement('li');
      const label = t(BLOCK_LABEL_KEYS[key] || key, key);
      li.innerHTML = `<span>${label}</span>`;
      const btn = document.createElement('button');
      btn.className = 'ghost dash-show-btn';
      btn.textContent = t('dash.show_btn', '+ Show');
      btn.addEventListener('click', () => showBlock(key));
      li.appendChild(btn);
      list.appendChild(li);
    });

    body.innerHTML = '';
    body.appendChild(title);
    body.appendChild(list);
  }

  /* ---- modo edición: aplicar / alternar ---- */
  function applyEditModeVisual() {
    /* Contrato CSS con A2: data-edit-mode="on|off" en <html>.
     * Cuando está "off", .dash-block-ctrl debe permanecer oculta SIEMPRE
     * (sin importar :hover) y los bloques no deben mostrar cursor de arrastre. */
    document.documentElement.dataset.editMode = editMode ? 'on' : 'off';
    /* v16: el toggle vive DENTRO del modal del tablero (no en la topbar). */
    const toggle = document.getElementById('dash-edit-toggle');
    if (toggle) toggle.checked = editMode;
    const label = document.getElementById('dash-edit-label');
    if (label) {
      label.setAttribute('data-i18n', editMode ? 'dash.edit_on' : 'dash.edit_off');
      label.textContent = t(editMode ? 'dash.edit_on' : 'dash.edit_off',
        editMode ? 'MODO EDICIÓN: ACTIVO' : 'MODO EDICIÓN');
    }
    const row = document.getElementById('dash-edit-row');
    if (row) {
      row.title = t(editMode ? 'dash.edit_title_on' : 'dash.edit_title_off',
        editMode ? 'Modo edición activo' : 'Activa el modo edición');
    }
  }

  function setEditMode(on) {
    editMode = !!on;
    saveEditMode();
    applyEditModeVisual();
    if (!editMode) {
      /* Salir de edición: cancelar cualquier draggable pendiente */
      document.querySelectorAll('[data-block]').forEach((a) => { a.draggable = false; });
      hideDropIndicator();
    }
  }

  /* v16: el botón de modo edición de la topbar (#edit-mode-btn) se eliminó.
     Ahora el modo edición es un interruptor DENTRO del modal del tablero. */

  /* ---- botón en topbar ---- */
  function addTopbarButton() {
    /* El botón #dash-btn lo añadimos al principio de .controls */
    if (document.getElementById('dash-btn')) return;
    const controls = document.querySelector('.controls');
    if (!controls) return;

    const btn = document.createElement('button');
    btn.id = 'dash-btn';
    btn.className = 'ghost';
    btn.setAttribute('title', t('dash.panel_title', 'Configuración del tablero'));
    btn.setAttribute('data-i18n', 'dash.btn_topbar');
    btn.textContent = t('dash.btn_topbar', 'TABLERO');

    btn.addEventListener('click', () => {
      updateConfigPanel();
      document.getElementById('dashboard-modal').classList.toggle('hidden');
    });

    /* Insertar antes del primer botón de .controls */
    controls.insertBefore(btn, controls.firstChild);
  }

  /* ---- escuchar cambios de idioma ---- */
  function setupI18nHook() {
    if (window.i18n && window.i18n.onChange) {
      window.i18n.onChange(() => {
        /* Actualizar títulos de controles ya inyectados */
        document.querySelectorAll('.dash-handle').forEach((h) =>
          h.setAttribute('title', t('dash.handle_title', 'Arrastrar para mover')));
        document.querySelectorAll('.dash-hide-btn').forEach((b) =>
          b.setAttribute('title', t('dash.hide_title', 'Ocultar este bloque')));
        /* Re-renderizar panel */
        updateConfigPanel();
        applyEditModeVisual();
        /* another language = other text heights */
        scheduleRelayout(60);
      });
    }
  }

  /* ---- validar que el layout guardado tenga todas las claves ---- */
  function sanitizeLayout() {
    const known = new Set(DEFAULT_ORDER.map((d) => d.key));

    /* Quitar claves que ya no existen */
    layout.order = layout.order.filter((o) => known.has(o.key));
    layout.hidden.forEach((k) => { if (!known.has(k)) layout.hidden.delete(k); });

    /* Añadir claves que faltan al final de la columna por defecto */
    DEFAULT_ORDER.forEach((def) => {
      if (!layout.order.find((o) => o.key === def.key)) {
        layout.order.push({ ...def });
      }
    });
  }

  /* ---- punto de entrada ---- */
  async function init() {
    try { await window.rogPrefs?.ready; } catch (_) { /* fallback to localStorage */ }
    layout = loadLayout();
    editMode = loadEditMode();
    sanitizeLayout();
    injectBlockControls();
    addTopbarButton();
    buildConfigPanel();
    applyLayout();
    renumber();
    initDragAndDrop();
    setupI18nHook();
    applyEditModeVisual();
    initSpaceAware();
  }

  /* Esperar a que el DOM esté listo */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

}());
