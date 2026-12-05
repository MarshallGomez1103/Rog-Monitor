/* Detalle GPU de solo lectura. Las APIs gráficas se consultan únicamente por acción explícita. */
(function (root) {
  'use strict';
  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    title: ['Detalle de GPU', 'GPU details', 'Détails GPU', 'Dettagli GPU', 'Detalhes da GPU', 'GPU 详情', 'GPU の詳細', 'GPU 상세 정보'],
    state_active: ['GPU activa', 'GPU active', 'GPU actif', 'GPU attiva', 'GPU ativa', 'GPU 活跃', 'GPU は稼働中', 'GPU 활성'],
    state_asleep: ['GPU dormida', 'GPU asleep', 'GPU en veille', 'GPU in sospensione', 'GPU em repouso', 'GPU 休眠', 'GPU はスリープ中', 'GPU 절전 상태'],
    state_disabled: ['GPU desactivada', 'GPU disabled', 'GPU désactivé', 'GPU disattivata', 'GPU desativada', 'GPU 已禁用', 'GPU は無効', 'GPU 비활성화'],
    state_unavailable: ['GPU no disponible', 'GPU unavailable', 'GPU indisponible', 'GPU non disponibile', 'GPU indisponível', 'GPU 不可用', 'GPU を利用できません', 'GPU 사용 불가'],
    runtime_unknown: ['No se pudo verificar el estado energético de la GPU.', 'The GPU power state could not be verified.', 'L’état d’alimentation du GPU n’a pas pu être vérifié.', 'Impossibile verificare lo stato energetico della GPU.', 'Não foi possível verificar o estado energético da GPU.', '无法验证 GPU 电源状态。', 'GPU の電源状態を確認できませんでした。', 'GPU 전원 상태를 확인할 수 없습니다.'],
    no_nvidia: ['No se detectó una GPU NVIDIA.', 'No NVIDIA GPU detected.', 'Aucun GPU NVIDIA détecté.', 'Nessuna GPU NVIDIA rilevata.', 'Nenhuma GPU NVIDIA detetada.', '未检测到 NVIDIA GPU。', 'NVIDIA GPU が検出されませんでした。', 'NVIDIA GPU가 감지되지 않았습니다.'],
    nvml_unavailable: ['El lector NVML no está disponible.', 'The NVML reader is unavailable.', 'Le lecteur NVML est indisponible.', 'Il lettore NVML non è disponibile.', 'O leitor NVML está indisponível.', 'NVML 读取器不可用。', 'NVML リーダーを利用できません。', 'NVML 리더를 사용할 수 없습니다.'],
    driver: ['Controlador', 'Driver', 'Pilote', 'Driver', 'Controlador', '驱动程序', 'ドライバー', '드라이버'],
    cuda: ['CUDA: máximo admitido por el controlador', 'CUDA: maximum supported by driver', 'CUDA : maximum pris en charge par le pilote', 'CUDA: massimo supportato dal driver', 'CUDA: máximo suportado pelo controlador', 'CUDA：驱动支持的最高版本', 'CUDA：ドライバーが対応する最大バージョン', 'CUDA: 드라이버가 지원하는 최대 버전'],
    util_overall: ['Uso global', 'Overall utilization', 'Utilisation globale', 'Utilizzo complessivo', 'Utilização global', '总体利用率', '全体の使用率', '전체 사용률'],
    encoder: ['Codificador de vídeo', 'Video encoder', 'Encodeur vidéo', 'Codificatore video', 'Codificador de vídeo', '视频编码器', '動画エンコーダー', '비디오 인코더'],
    decoder: ['Decodificador de vídeo', 'Video decoder', 'Décodeur vidéo', 'Decodificatore video', 'Descodificador de vídeo', '视频解码器', '動画デコーダー', '비디오 디코더'],
    pcie_gen: ['Generación PCIe actual', 'Current PCIe generation', 'Génération PCIe actuelle', 'Generazione PCIe attuale', 'Geração PCIe atual', '当前 PCIe 代数', '現在の PCIe 世代', '현재 PCIe 세대'],
    pcie_gen_max: ['Generación PCIe máxima', 'Maximum PCIe generation', 'Génération PCIe maximale', 'Generazione PCIe massima', 'Geração PCIe máxima', '最高 PCIe 代数', '最大 PCIe 世代', '최대 PCIe 세대'],
    pcie_width: ['Líneas PCIe actuales', 'Current PCIe lanes', 'Lignes PCIe actuelles', 'Linee PCIe attuali', 'Ligações PCIe atuais', '当前 PCIe 通道数', '現在の PCIe レーン数', '현재 PCIe 레인 수'],
    pcie_width_max: ['Líneas PCIe máximas', 'Maximum PCIe lanes', 'Lignes PCIe maximales', 'Linee PCIe massime', 'Ligações PCIe máximas', '最大 PCIe 通道数', '最大 PCIe レーン数', '최대 PCIe 레인 수'],
    power_limit_w: ['Límite de potencia', 'Power limit', 'Limite de puissance', 'Limite di potenza', 'Limite de potência', '功率限制', '電力制限', '전력 한도'],
    vram_used_mib: ['VRAM utilizada', 'VRAM used', 'VRAM utilisée', 'VRAM utilizzata', 'VRAM utilizada', '已用显存', '使用中の VRAM', '사용 중인 VRAM'],
    vram_total_mib: ['VRAM total', 'Total VRAM', 'VRAM totale', 'VRAM totale', 'VRAM total', '显存总量', 'VRAM 合計', '총 VRAM'],
    engine_3d: ['Motor 3D', '3D engine', 'Moteur 3D', 'Motore 3D', 'Motor 3D', '3D 引擎', '3D エンジン', '3D 엔진'],
    engine_copy: ['Motor de copia', 'Copy engine', 'Moteur de copie', 'Motore di copia', 'Motor de cópia', '复制引擎', 'コピーエンジン', '복사 엔진'],
    vulkan: ['Vulkan: dispositivos reportados', 'Vulkan: reported devices', 'Vulkan : périphériques signalés', 'Vulkan: dispositivi rilevati', 'Vulkan: dispositivos reportados', 'Vulkan：报告的设备', 'Vulkan：報告されたデバイス', 'Vulkan: 보고된 장치'],
    opengl: ['OpenGL: renderizador reportado', 'OpenGL: reported renderer', 'OpenGL : moteur de rendu signalé', 'OpenGL: renderer rilevato', 'OpenGL: renderizador reportado', 'OpenGL：报告的渲染器', 'OpenGL：報告されたレンダラー', 'OpenGL: 보고된 렌더러'],
    unknown: ['No disponible', 'Not available', 'Indisponible', 'Non disponibile', 'Não disponível', '不可用', '利用不可', '사용 불가'],
    stale: ['Dato anterior', 'Outdated sample', 'Donnée ancienne', 'Dato precedente', 'Dado anterior', '过期数据', '古いサンプル', '오래된 데이터'],
    source: ['Fuente: {source}', 'Source: {source}', 'Source : {source}', 'Fonte: {source}', 'Fonte: {source}', '来源：{source}', '情報源：{source}', '출처: {source}'],
    sampled: ['Muestra: {time} UTC', 'Sample: {time} UTC', 'Échantillon : {time} UTC', 'Campione: {time} UTC', 'Amostra: {time} UTC', '采样：{time} UTC', 'サンプル：{time} UTC', '샘플: {time} UTC'],
    query: ['Consultar APIs gráficas', 'Query graphics APIs', 'Interroger les API graphiques', 'Consulta API grafiche', 'Consultar APIs gráficas', '查询图形 API', 'グラフィックス API を照会', '그래픽 API 조회'],
    querying: ['Consultando APIs gráficas…', 'Querying graphics APIs…', 'Interrogation des API graphiques…', 'Consultazione API grafiche…', 'A consultar APIs gráficas…', '正在查询图形 API…', 'グラフィックス API を照会中…', '그래픽 API 조회 중…'],
    api_error: ['No se pudieron consultar las APIs gráficas.', 'Graphics APIs could not be queried.', 'Impossible d’interroger les API graphiques.', 'Impossibile consultare le API grafiche.', 'Não foi possível consultar as APIs gráficas.', '无法查询图形 API。', 'グラフィックス API を照会できませんでした。', '그래픽 API를 조회할 수 없습니다.'],
    close: ['Cerrar', 'Close', 'Fermer', 'Chiudi', 'Fechar', '关闭', '閉じる', '닫기'],
  };
  const TEXT = Object.fromEntries(Object.entries(WORDS).map(([key, values]) =>
    ['gpu.info.' + key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));
  const KEYS = ['driver', 'cuda', 'util_overall', 'encoder', 'decoder', 'pcie_gen', 'pcie_gen_max',
    'pcie_width', 'pcie_width_max', 'power_limit_w', 'vram_used_mib', 'vram_total_mib', 'engine_3d', 'engine_copy', 'vulkan', 'opengl'];
  function text(key, translate, vars) {
    const full = 'gpu.info.' + key;
    const value = typeof translate === 'function' ? translate(full, vars) : null;
    return (value && value !== full ? value : TEXT[full].en)
      .replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
  }
  const nonempty = (value) => typeof value === 'string' && value.trim() ? value : null;
  function metricValue(key, metric) {
    const value = metric?.value;
    if (metric?.supported !== true) return null;
    if (key === 'vulkan' && Array.isArray(value)) {
      return value.map((device) => [nonempty(device?.name), nonempty(device?.api_version), nonempty(device?.device_type)].filter(Boolean).join(' · ')).filter(Boolean).join('; ') || null;
    }
    if (key === 'opengl' && value && typeof value === 'object') {
      return [nonempty(value.vendor), nonempty(value.renderer), nonempty(value.version)].filter(Boolean).join(' · ') || null;
    }
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && (metric.unit !== '%' || value <= 100)) return String(value) + (nonempty(metric.unit) ? ' ' + metric.unit : '');
    return nonempty(value);
  }
  function viewModel(snapshot, translate = root && root.t) {
    const info = snapshot?.gpu?.info || {};
    const state = ['active', 'asleep', 'disabled', 'unavailable'].includes(info.state) ? info.state : 'unavailable';
    const reason = ['runtime_unknown', 'no_nvidia', 'nvml_unavailable'].includes(info.reason_code)
      ? text(info.reason_code, translate) : '';
    return { state, stateText: text('state_' + state, translate), reason,
      model: nonempty(snapshot?.gpu?.active?.name) || '', canQueryApis: state === 'active',
      rows: KEYS.map((key) => {
        const metric = key === 'vulkan' || key === 'opengl' ? info.apis?.[key] : info[key];
        const value = metricValue(key, metric);
        return { key, label: text(key, translate), value: value ?? text('unknown', translate), supported: metric?.supported === true,
          unit: nonempty(metric?.unit),
          percent: value !== null && metric.unit === '%' && typeof metric.value === 'number' ? metric.value : null,
          source: nonempty(metric?.source) || '', ts: typeof metric?.ts === 'number' && Number.isFinite(metric.ts) && metric.ts >= 0 ? metric.ts : null,
          stale: metric?.stale === true };
      }) };
  }
  function render(snapshot, translate = root && root.t) {
    const esc = (root ? root.RogUiUtils : require('./ui-utils.js')).escapeHtml;
    return '<dl class="gpu-info-list">' + viewModel(snapshot, translate).rows.map((row) => {
      const time = row.ts !== null && Number.isFinite(new Date(row.ts * 1000).getTime()) ? new Date(row.ts * 1000).toISOString().slice(11, 19) : null;
      return `<div class="gpu-info-row" data-gpu-info="${row.key}"><dt>${esc(row.label)}</dt><dd>${esc(row.value)}` +
        (row.percent !== null ? `<meter min="0" max="100" value="${row.percent}" aria-label="${esc(row.label)}">${esc(row.value)}</meter>` : '') +
        (row.stale ? `<small class="gpu-info-stale">${esc(text('stale', translate))}</small>` : '') +
        (row.source ? `<small>${esc(text('source', translate, { source: row.source }))}</small>` : '') +
        (time ? `<small>${esc(text('sampled', translate, { time }))}</small>` : '') + '</dd></div>';
    }).join('') + '</dl>';
  }

  let initialized = false, modal = null, latest = null, returnFocus = null, querying = false, apis = null, apisAt = 0, generation = 0;
  function current() {
    const age = Date.now() - apisAt;
    const cached = apis && Object.fromEntries(Object.entries(apis).map(([key, metric]) =>
      [key, age < 0 || age >= 300000 ? { ...metric, stale: true } : metric]));
    return cached ? { ...latest, gpu: { ...latest?.gpu, info: { ...latest?.gpu?.info, apis: cached } } } : latest;
  }
  function refresh() {
    if (!modal) return;
    const view = viewModel(current());
    modal.dataset.state = view.state;
    modal.querySelector('#gpu-info-title').textContent = text('title', root.t);
    modal.querySelector('#gpu-info-state').textContent = [view.model, view.stateText, view.reason].filter(Boolean).join(' · ');
    modal.querySelector('#gpu-info-body').innerHTML = render(current());
    const button = modal.querySelector('#gpu-info-query');
    button.textContent = text('query', root.t);
    button.disabled = querying || !view.canQueryApis || typeof root.rog?.getGpuApis !== 'function';
    if (button.disabled && document.activeElement === button) modal.querySelector('#gpu-info-close').focus();
    modal.querySelector('#gpu-info-close').textContent = text('close', root.t);
  }
  async function queryApis() {
    if (querying || !viewModel(latest).canQueryApis || typeof root.rog?.getGpuApis !== 'function') return;
    const age = Date.now() - apisAt;
    if (apis && age >= 0 && age < 300000) return;
    querying = true;
    const request = generation;
    modal.querySelector('#gpu-info-status').textContent = text('querying', root.t);
    refresh();
    try {
      const result = await root.rog.getGpuApis();
      if (request !== generation || !viewModel(latest).canQueryApis) return;
      if (!result || result.ok === false || !result.apis) throw new Error('api_unavailable');
      apis = result.apis;
      apisAt = Date.now();
      modal.querySelector('#gpu-info-status').textContent = '';
    } catch (_) {
      if (request === generation) modal.querySelector('#gpu-info-status').textContent = text('api_error', root.t);
    } finally { querying = false; refresh(); }
  }
  function build() {
    if (modal) return;
    modal = document.createElement('div');
    modal.id = 'gpu-info-modal'; modal.className = 'modal hidden';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'gpu-info-title');
    modal.innerHTML = '<div class="modal-card gpu-info-card"><h3 id="gpu-info-title"></h3><p class="sub" id="gpu-info-state"></p>' +
      '<div id="gpu-info-body"></div><button class="ghost" type="button" id="gpu-info-query"></button>' +
      '<p id="gpu-info-status" role="status" aria-live="polite"></p><button class="ghost modal-close" type="button" id="gpu-info-close"></button></div>';
    document.body.appendChild(modal);
    modal.querySelector('#gpu-info-close').addEventListener('click', close);
    modal.querySelector('#gpu-info-query').addEventListener('click', queryApis);
    modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  }
  function init() {
    if (initialized || !root || typeof document === 'undefined') return;
    initialized = true;
    if (typeof root.rog?.onStats === 'function') root.rog.onStats((stats) => {
      latest = stats;
      if (!viewModel(latest).canQueryApis) { apis = null; generation++; if (modal) modal.querySelector('#gpu-info-status').textContent = ''; }
      if (modal && !modal.classList.contains('hidden')) refresh();
    });
    if (typeof root.i18n?.onChange === 'function') root.i18n.onChange(refresh);
    document.addEventListener('keydown', (event) => {
      if (!modal || modal.classList.contains('hidden')) return;
      if (event.key === 'Escape') close();
      if (event.key === 'Tab') {
        const last = modal.querySelector('#gpu-info-close');
        const query = modal.querySelector('#gpu-info-query');
        const first = query.disabled ? last : query;
        if ((!event.shiftKey && document.activeElement === last) || (event.shiftKey && document.activeElement === first)) {
          event.preventDefault(); (event.shiftKey ? last : first).focus();
        }
      }
    });
  }
  function open(trigger) {
    init(); build();
    if (modal.classList.contains('hidden')) returnFocus = trigger || document.activeElement;
    modal.classList.remove('hidden'); refresh(); modal.querySelector('#gpu-info-close').focus();
  }
  function close() {
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    if (returnFocus?.isConnected) returnFocus.focus();
  }
  if (root && typeof root.i18n?.register === 'function') root.i18n.register(TEXT);
  const api = { viewModel, render, init, open, close };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogGpuInfo = api;
  if (root && typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : null);
