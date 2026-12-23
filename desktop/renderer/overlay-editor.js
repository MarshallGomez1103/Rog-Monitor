/* ROG Monitor — editor y acceso rápido del overlay (S11 / ADR-0007).
 * Only wires the DOM: OVERLAY button in the bar (1 click, Ctrl+Shift+O), settings modal,
 * size S/M/L/XL and metrics chosen one by one (S11b), skin, row order (up/down buttons,
 * keyboard accessible), free offset bounded to the monitor, live preview (the same
 * nodes as the overlay, overlay-view.js), compatibility mode (XWayland, asks for a restart) and game mode
 * (MangoHud). The logic lives in overlay-metrics.js / overlay-prefs.js (renderer) and
 * overlay-window.js / mangohud-block.js (main).
 * Se carga después de app.js: usa sus globales $, t, toast, rogChoiceDialog y closeControlMenus. */
(function () {
  'use strict';

  const OV = window.RogOverlayPrefs;
  const OM = window.RogOverlayMetrics;
  const VIEW = window.RogOverlayView;
  const overlayPrefs = OV.parse(localStorage.getItem('overlayPrefs'));
  let overlayReturnFocus = null;
  let offsetRange = null;      // offset limits computed by main (list-displays)
  let placeInfo = null;        // monitor + overlay size for the placement map (list-displays)
  let placeDrag = null;        // { id, start, x, y, scale } while the box is dragged
  let previewUnsub = null;     // stats listener only while the modal is open (no extra IPC)

  if (window.i18n && typeof window.i18n.register === 'function') {
    window.i18n.register({
      'overlay.monitors_reading': { es: 'Leyendo monitores…', en: 'Reading monitors…', fr: 'Lecture des écrans…', it: 'Lettura dei monitor…', pt: 'Lendo os monitores…', zh: '正在读取显示器…', ja: 'モニターを読み込み中…', ko: '모니터를 읽는 중…' },
      'overlay.monitors_none': { es: 'No se encontró ningún monitor', en: 'No monitor found', fr: 'Aucun écran trouvé', it: 'Nessun monitor trovato', pt: 'Nenhum monitor encontrado', zh: '未找到显示器', ja: 'モニターが見つかりません', ko: '모니터를 찾을 수 없습니다' },
      'overlay.unread_monitors': { es: 'No se pudo leer la lista de monitores.', en: 'The list of monitors could not be read.', fr: 'Impossible de lire la liste des écrans.', it: 'Impossibile leggere l’elenco dei monitor.', pt: 'Não foi possível ler a lista de monitores.', zh: '无法读取显示器列表。', ja: 'モニターの一覧を読み込めませんでした。', ko: '모니터 목록을 읽을 수 없습니다.' },
      'overlay.unread_fps': { es: 'No se pudo comprobar el registro de FPS.', en: 'FPS logging could not be checked.', fr: 'Impossible de vérifier l’enregistrement des FPS.', it: 'Impossibile controllare la registrazione degli FPS.', pt: 'Não foi possível verificar o registo de FPS.', zh: '无法检查 FPS 记录。', ja: 'FPS の記録を確認できませんでした。', ko: 'FPS 기록을 확인할 수 없습니다.' },
      'overlay.unread_game': { es: 'No se pudo comprobar el modo juego (MangoHud).', en: 'Game mode (MangoHud) could not be checked.', fr: 'Impossible de vérifier le mode jeu (MangoHud).', it: 'Impossibile controllare la modalità gioco (MangoHud).', pt: 'Não foi possível verificar o modo de jogo (MangoHud).', zh: '无法检查游戏模式 (MangoHud)。', ja: 'ゲームモード (MangoHud) を確認できませんでした。', ko: '게임 모드(MangoHud)를 확인할 수 없습니다.' },
    });
  }

  /* ---- preview: the same card as the overlay, with the samples the window already receives ---- */
  function currentStats() {
    // lastStats is app.js's global (latest sample); no samples yet -> sample data
    return typeof lastStats !== 'undefined' && lastStats ? lastStats : null;
  }

  function paintPreview(stats) {
    const live = stats || currentStats();
    const s = live || OM.SAMPLE_STATS;
    const card = $('ov-preview-card');
    card.className = VIEW.cardClass(overlayPrefs.skin);
    card.style.setProperty('--scale', String(OM.scaleFactor(overlayPrefs.scale)));
    $('ov-preview-prof').textContent = VIEW.profileText(s);
    const limits = s.limits || s.temp_colors || OM.DEFAULT_LIMITS;
    VIEW.paint($('ov-preview-rows'), OM.rows(s, overlayPrefs.metrics, limits, overlayPrefs.order), document);
    $('ov-preview-src').textContent = t(live ? 'overlay.preview_live' : 'overlay.preview_sample');
  }

  function saveOverlayPrefs() {
    try { localStorage.setItem('overlayPrefs', JSON.stringify(overlayPrefs)); } catch (_) {}
  }

  function paintOverlayToggle() {
    $('overlay-toggle').setAttribute('aria-pressed', String(overlayPrefs.enabled));
    $('overlay-toggle').classList.toggle('active', overlayPrefs.enabled);
    $('overlay-enabled').checked = overlayPrefs.enabled;
  }

  // Se manda siempre (también apagado) para que la bandeja encienda con las prefs del usuario.
  async function pushOverlay() {
    const res = await window.rog.setOverlay(overlayPrefs);
    if (!res.ok) toast(t('toast.overlay_failed'));
    paintOverlayToggle();
  }

  function setOverlayEnabled(on) {
    overlayPrefs.enabled = on;
    saveOverlayPrefs();
    pushOverlay();
  }

  /* ---- reads that can fail: the dialog stays up, says what was not read and offers it again ---- */
  // The answer, or null when the read fails, says no, or has not answered after 10 s.
  function read(call) {
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve(null), 10000);
      const done = (res) => { clearTimeout(late); resolve(res && res.ok !== false ? res : null); };
      new Promise((ok) => ok(call())).then(done, () => done(null));
    });
  }

  // One message with its "Try again", placed just before `anchorId`.
  function unreadNote(key, anchorId, again) {
    const box = document.createElement('div');
    box.className = 'ov-unread hidden';
    box.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.setAttribute('data-i18n', key);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'v25-btn';
    retry.setAttribute('data-i18n', 'config.retry');
    retry.addEventListener('click', () => { $('overlay-close').focus(); again(); });
    box.append(text, retry);
    const anchor = $(anchorId);
    if (anchor.parentNode) anchor.parentNode.insertBefore(box, anchor);
    return { show(on) {
      text.textContent = t(key);
      retry.textContent = t('config.retry');
      box.classList[on ? 'remove' : 'add']('hidden');
    } };
  }

  // The monitor list never looks blank: it says it is being read, that there is none, or "—".
  function monitorPlaceholder(text) {
    $('overlay-display').replaceChildren(new Option(text, ''));
  }

  async function refreshOverlayModal() {
    if (!$('overlay-display').value) monitorPlaceholder(t('overlay.monitors_reading'));
    const res = await read(() => window.rog.listDisplays());
    monitorsNote.show(!res);
    $('overlay-display').disabled = !res || !res.displays?.length;
    if (!res) { monitorPlaceholder('—'); return; }
    if (!res.displays?.length) monitorPlaceholder(t('overlay.monitors_none'));
    else $('overlay-display').replaceChildren(...OV.monitorOptions(res.displays, t).map((o) => new Option(o.label, o.value)));
    if (res.active != null) $('overlay-display').value = String(res.active);
    const v = OV.noticeView(res, t);
    $('overlay-notice').classList.toggle('hidden', !v.text);
    $('overlay-notice').dataset.level = v.level;
    $('overlay-notice-text').textContent = v.text;
    $('overlay-notice-action').classList.toggle('hidden', !v.action);
    $('overlay-notice-action').dataset.action = v.action;
    $('overlay-notice-action').textContent = v.actionLabel;
    $('overlay-compat-row').classList.toggle('hidden', !v.offerCompat);
    $('overlay-compat').checked = !!(res.mode && res.mode.compat);
    offsetRange = res.offsetRange || null;
    const lim = OV.offsetLimits(offsetRange);
    for (const [k, id] of [['x', 'overlay-offset-x'], ['y', 'overlay-offset-y']]) {
      $(id).min = String(lim[k].min);
      $(id).max = String(lim[k].max);
    }
    $('overlay-offset-range').textContent = OV.offsetRangeText(offsetRange, t);
    placeInfo = res.placement || null;
    paintPlace();
  }

  /* ---- placement map: drag the box (or click the map, or arrow keys) to move the overlay ---- */
  function paintPlace(offset) {
    const o = offset || { x: overlayPrefs.offsetX, y: overlayPrefs.offsetY };
    const v = OV.mapView(placeInfo, o, offsetRange);
    $('ov-place-map').classList.toggle('hidden', !v);
    $('ov-place-none').classList.toggle('hidden', !!v);
    if (!v) return null;
    const map = $('ov-place-map');
    map.style.width = `${v.width}px`;
    map.style.height = `${v.height}px`;
    const box = $('ov-place-box');
    Object.assign(box.style, { left: `${v.box.left}px`, top: `${v.box.top}px`, width: `${v.box.width}px`, height: `${v.box.height}px` });
    box.setAttribute('aria-valuetext', t('overlay.place_label', { x: v.offset.x, y: v.offset.y }));
    box.setAttribute('aria-label', t('overlay.place_title'));
    return v;
  }

  function showOffset(o) {
    $('overlay-offset-x').value = o.x;
    $('overlay-offset-y').value = o.y;
    paintPlace(o);
  }

  function placeStart(e) {
    if (e.button !== 0) return;
    const v = OV.mapView(placeInfo, { x: overlayPrefs.offsetX, y: overlayPrefs.offsetY }, offsetRange);
    if (!v) return;
    let start = v.offset;
    if (e.target !== $('ov-place-box')) {
      // a click on the empty map puts the box there, then the drag goes on from that point
      const r = $('ov-place-map').getBoundingClientRect();
      start = OV.offsetAt(placeInfo, e.clientX - r.left, e.clientY - r.top, v.scale, offsetRange);
      showOffset(start);
    }
    placeDrag = { id: e.pointerId, start, x: e.clientX, y: e.clientY, scale: v.scale, last: start };
    $('ov-place-box').classList.add('dragging');
    $('ov-place-map').setPointerCapture(e.pointerId);
    $('ov-place-box').focus();
    e.preventDefault();
  }

  function placeMove(e) {
    if (!placeDrag || e.pointerId !== placeDrag.id) return;
    placeDrag.last = OV.dragOffset(placeDrag.start, e.clientX - placeDrag.x, e.clientY - placeDrag.y, placeDrag.scale, offsetRange);
    showOffset(placeDrag.last);
  }

  function placeEnd(e) {
    if (!placeDrag || e.pointerId !== placeDrag.id) return;
    const o = placeDrag.last;
    placeDrag = null;
    $('ov-place-box').classList.remove('dragging');
    patchOverlay({ offsetX: o.x, offsetY: o.y });
  }

  function paintSeg(host, attr, value) {
    $(host).querySelectorAll(`[data-${attr}]`).forEach((b) => {
      const on = b.dataset[attr] === value;
      b.setAttribute('aria-pressed', String(on));
      b.classList.toggle('on', on);
    });
  }
  const paintScale = () => paintSeg('ov-scale', 'scale', overlayPrefs.scale);
  const paintSkin = () => paintSeg('ov-skin', 'skin', overlayPrefs.skin);

  function segButton(attr, id, text, tip) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'v25-seg';
    b.dataset[attr] = id;
    b.textContent = text;
    if (tip) { b.title = tip; b.setAttribute('aria-label', tip); }
    return b;
  }

  function moveButton(r, delta, index, count) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'v25-btn ov-move';
    b.id = `ov-mv-${r.id}-${delta < 0 ? 'up' : 'down'}`;
    b.dataset.row = r.id;
    b.dataset.move = String(delta);
    b.textContent = delta < 0 ? '↑' : '↓';
    b.title = t(delta < 0 ? 'overlay.order_up' : 'overlay.order_down', { row: r.label });
    b.setAttribute('aria-label', b.title);
    b.disabled = delta < 0 ? index === 0 : index === count - 1;
    return b;
  }

  // S/M/L/XL buttons, skin and one checkbox per metric, grouped by row with the overlay's colour
  // label, in the chosen order and with up/down at the end. Rebuilt when the modal opens (current
  // language) and on reorder; changes arrive by delegation.
  function buildOverlayControls() {
    $('ov-scale').replaceChildren(...OM.scaleOptions().map((o) => segButton('scale', o.id, o.id, t('overlay.size_tip', { pct: o.pct }))));
    paintScale();
    $('ov-skin').replaceChildren(...OM.SKIN_IDS.map((id) => segButton('skin', id, t(`overlay.skin_${id}`))));
    paintSkin();
    const order = OM.normalizeOrder(overlayPrefs.order);
    const byId = Object.fromEntries(OM.ROWS.map((r) => [r.id, r]));
    $('ov-metrics').replaceChildren(...order.map((id, index) => {
      const r = byId[id];
      const row = document.createElement('div');
      row.className = 'ov-mrow';
      row.dataset.row = r.id;
      const tag = document.createElement('span');
      tag.className = 'ov-mtag';
      tag.textContent = r.label;
      tag.style.color = r.color;
      row.appendChild(tag);
      const checks = document.createElement('div');
      checks.className = 'ov-mchecks';
      for (const m of r.metrics) {
        const label = document.createElement('label');
        label.className = 'check-row';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.id = `ov-m-${m}`;
        box.dataset.metric = m;
        box.checked = overlayPrefs.metrics.includes(m);
        box.setAttribute('aria-label', `${r.label} · ${t(OM.metricKey(m))}`);
        const text = document.createElement('span');
        text.textContent = t(OM.metricKey(m));
        label.append(box, text);
        checks.appendChild(label);
      }
      row.appendChild(checks);
      const moves = document.createElement('div');
      moves.className = 'ov-moves';
      moves.append(moveButton(r, -1, index, order.length), moveButton(r, 1, index, order.length));
      row.appendChild(moves);
      return row;
    }));
  }

  async function refreshGameMissing() {
    const game = await read(() => window.rog.getGameMode());
    $('game-mode-missing').textContent = OV.missingText(game && game.missing, t);
    return game;
  }

  // FPS logging and game mode are both MangoHud; neither box can be used until it is read.
  async function refreshMango() {
    $('fps-logging').disabled = true;
    $('game-mode').disabled = true;
    fpsNote.show(false);
    gameNote.show(false);
    const fpsRead = read(() => window.rog.getFpsLogging()).then((fps) => {
      fpsNote.show(!fps);
      if (!fps) return;
      $('fps-logging').checked = !!fps.enabled;
      $('fps-logging').disabled = !fps.mangohud;
      if (!fps.mangohud) $('fps-note').textContent = t('overlay.no_mangohud');
    });
    const gameRead = refreshGameMissing().then((game) => {
      gameNote.show(!game);
      if (!game) return;
      $('game-mode').checked = !!game.enabled;
      $('game-mode').disabled = !game.mangohud;
    });
    await Promise.all([fpsRead, gameRead]);
  }

  function openOverlayModal() {
    closeControlMenus();
    overlayReturnFocus = document.activeElement;
    $('overlay-modal').classList.remove('hidden'); // at once: no read may keep the switch out of reach
    paintOverlayToggle();
    $('overlay-corner').value = overlayPrefs.corner;
    $('overlay-offset-x').value = overlayPrefs.offsetX;
    $('overlay-offset-y').value = overlayPrefs.offsetY;
    buildOverlayControls();
    paintPreview();
    if (!previewUnsub && window.rog.onStats) previewUnsub = window.rog.onStats((st) => paintPreview(st));
    refreshOverlayModal();
    refreshMango();
  }

  const monitorsNote = unreadNote('overlay.unread_monitors', 'overlay-notice', () => refreshOverlayModal());
  const fpsNote = unreadNote('overlay.unread_fps', 'fps-note', refreshMango);
  const gameNote = unreadNote('overlay.unread_game', 'game-mode-missing', refreshMango);
  for (const id of ['ov-scale', 'ov-skin']) $(id).classList.add('v25-segs');
  for (const id of ['overlay-offset-reset', 'overlay-notice-action']) {
    $(id).classList.remove('ghost');
    $(id).classList.add('v25-btn');
  }

  function closeOverlayModal() {
    $('overlay-modal').classList.add('hidden');
    if (previewUnsub) { previewUnsub(); previewUnsub = null; }
    if (overlayReturnFocus && overlayReturnFocus.focus) overlayReturnFocus.focus();
  }

  async function askOverlayRestart() {
    const res = await rogChoiceDialog({ title: t('overlay.compat'), message: t('overlay.restart_msg'),
      okLabel: t('overlay.restart_now'), cancelLabel: t('overlay.restart_later') });
    if (res.choice === 'ok') window.rog.relaunchApp();
  }

  async function setOverlayCompat(on) {
    const res = await window.rog.setOverlayCompat(on);
    if (!res.ok) toast(t('overlay.compat_failed'));
    await refreshOverlayModal();
    if (res.ok && res.restart) await askOverlayRestart();
  }

  // Escritura de un bloque de MangoHud (FPS o modo juego): revierte la casilla si falla.
  async function toggleMangoBlock(el, call, onKey, offKey) {
    const res = await call(el.checked);
    if (!res.ok) { el.checked = !el.checked; toast(t('overlay.mango_failed')); return; }
    toast(t(res.enabled ? onKey : offKey));
  }

  $('overlay-toggle').addEventListener('click', () => setOverlayEnabled(!overlayPrefs.enabled));
  $('overlay-settings').addEventListener('click', openOverlayModal);
  $('overlay-btn').addEventListener('click', openOverlayModal);
  $('overlay-close').addEventListener('click', closeOverlayModal);
  $('overlay-modal').addEventListener('click', (e) => { if (e.target === $('overlay-modal')) closeOverlayModal(); });
  window.addEventListener('keydown', (e) => {
    if (OV.isToggleShortcut(e)) { e.preventDefault(); setOverlayEnabled(!overlayPrefs.enabled); }
  });
  // Capture: runs before a question on top of the dialog closes itself on the same Escape.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('overlay-modal').classList.contains('hidden')
      && $('confirm-modal').classList.contains('hidden')) { e.preventDefault?.(); closeOverlayModal(); }
  }, true);
  window.rog.onOverlayState(({ enabled }) => { overlayPrefs.enabled = !!enabled; saveOverlayPrefs(); paintOverlayToggle(); });
  $('overlay-enabled').addEventListener('change', (e) => setOverlayEnabled(e.target.checked));
  async function patchOverlay(patch) {
    Object.assign(overlayPrefs, OV.normalize({ ...overlayPrefs, ...patch }));
    saveOverlayPrefs();
    paintPreview();
    await pushOverlay();
    refreshOverlayModal();
  }
  const overlayField = (id, apply) => $(id).addEventListener('change', (e) => patchOverlay(apply(e.target)));
  overlayField('overlay-display', (el) => ({ monitor: Number(el.value), displayId: null }));
  overlayField('overlay-corner', (el) => ({ corner: el.value }));
  // free offset: bounded to what fits on the monitor and the field shows the real value
  const offsetField = (id, key, axis) => overlayField(id, (el) => {
    const v = OV.clampOffset(el.value, offsetRange, axis);
    el.value = v;
    return { [key]: v };
  });
  offsetField('overlay-offset-x', 'offsetX', 'x');
  offsetField('overlay-offset-y', 'offsetY', 'y');
  $('overlay-offset-reset').addEventListener('click', () => {
    $('overlay-offset-x').value = 0;
    $('overlay-offset-y').value = 0;
    patchOverlay({ offsetX: 0, offsetY: 0 });
  });
  $('ov-place-map').addEventListener('pointerdown', placeStart);
  $('ov-place-map').addEventListener('pointermove', placeMove);
  $('ov-place-map').addEventListener('pointerup', placeEnd);
  $('ov-place-map').addEventListener('pointercancel', placeEnd);
  $('ov-place-box').addEventListener('keydown', (e) => {
    const o = OV.nudgeOffset({ x: overlayPrefs.offsetX, y: overlayPrefs.offsetY }, e.key, e.shiftKey, offsetRange);
    if (!o) return;
    e.preventDefault();
    showOffset(o);
    patchOverlay({ offsetX: o.x, offsetY: o.y });
  });
  // size and skin: applied live (the overlay window refits to its card)
  $('ov-scale').addEventListener('click', (e) => {
    const b = e.target.closest('[data-scale]');
    if (b) { patchOverlay({ scale: b.dataset.scale }); paintScale(); }
  });
  $('ov-skin').addEventListener('click', (e) => {
    const b = e.target.closest('[data-skin]');
    if (b) { patchOverlay({ skin: b.dataset.skin }); paintSkin(); }
  });
  // order: up/down; focus stays on the pressed button (or on the other one if it reached the edge)
  $('ov-metrics').addEventListener('click', (e) => {
    const b = e.target.closest('[data-move]');
    if (!b || b.disabled) return;
    const { row, move } = b.dataset;
    patchOverlay({ order: OM.moveRow(overlayPrefs.order, row, Number(move)) });
    buildOverlayControls();
    const same = $(b.id);
    const other = $(`ov-mv-${row}-${move === '-1' ? 'down' : 'up'}`);
    (same && !same.disabled ? same : other).focus();
  });
  $('ov-metrics').addEventListener('change', async (e) => {
    const m = e.target.dataset && e.target.dataset.metric;
    if (!m) return;
    await patchOverlay({ metrics: OM.toggleMetric(overlayPrefs.metrics, m, e.target.checked) });
    refreshGameMissing(); // FAN no existe en MangoHud: el aviso sigue a la elección
  });
  $('overlay-compat').addEventListener('change', (e) => setOverlayCompat(e.target.checked));
  $('overlay-notice-action').addEventListener('click', (e) => {
    if (e.currentTarget.dataset.action === 'enable') setOverlayCompat(true);
    else if (e.currentTarget.dataset.action === 'restart') askOverlayRestart();
  });
  $('fps-logging').addEventListener('change', (e) => toggleMangoBlock(e.target, window.rog.setFpsLogging, 'overlay.fps_on', 'overlay.fps_off'));
  $('game-mode').addEventListener('change', (e) => toggleMangoBlock(e.target, window.rog.setGameMode, 'overlay.game_on', 'overlay.game_off'));

  pushOverlay();
})();
