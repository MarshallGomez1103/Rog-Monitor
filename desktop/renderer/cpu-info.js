/* Información de CPU: presentación de capacidades declaradas, sin inferencias de hardware. */
(function (root) {
  'use strict';

  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  const WORDS = {
    tab_grid: ['Núcleos', 'Cores', 'Cœurs', 'Core', 'Núcleos', '核心', 'コア', '코어'],
    tab_info: ['Información', 'Information', 'Informations', 'Informazioni', 'Informações', '信息', '情報', '정보'],
    model: ['Modelo', 'Model', 'Modèle', 'Modello', 'Modelo', '型号', 'モデル', '모델'],
    sockets: ['Sockets', 'Sockets', 'Sockets', 'Socket', 'Sockets', '插槽', 'ソケット', '소켓'],
    physical_cores: ['Núcleos físicos', 'Physical cores', 'Cœurs physiques', 'Core fisici', 'Núcleos físicos', '物理核心', '物理コア', '물리 코어'],
    logical_cpus: ['Procesadores lógicos', 'Logical processors', 'Processeurs logiques', 'Processori logici', 'Processadores lógicos', '逻辑处理器', '論理プロセッサー', '논리 프로세서'],
    performance_cores: ['Núcleos de rendimiento (P)', 'Performance cores (P)', 'Cœurs de performance (P)', 'Core prestazioni (P)', 'Núcleos de desempenho (P)', '性能核心 (P)', '高性能コア (P)', '성능 코어 (P)'],
    efficiency_cores: ['Núcleos de eficiencia (E)', 'Efficiency cores (E)', 'Cœurs d’efficacité (E)', 'Core efficienza (E)', 'Núcleos de eficiência (E)', '能效核心 (E)', '高効率コア (E)', '효율 코어 (E)'],
    l1d: ['Caché L1 de datos', 'L1 data cache', 'Cache L1 de données', 'Cache dati L1', 'Cache L1 de dados', 'L1 数据缓存', 'L1 データキャッシュ', 'L1 데이터 캐시'],
    l1i: ['Caché L1 de instrucciones', 'L1 instruction cache', 'Cache L1 d’instructions', 'Cache istruzioni L1', 'Cache L1 de instruções', 'L1 指令缓存', 'L1 命令キャッシュ', 'L1 명령어 캐시'],
    l2: ['Caché L2', 'L2 cache', 'Cache L2', 'Cache L2', 'Cache L2', 'L2 缓存', 'L2 キャッシュ', 'L2 캐시'],
    l3: ['Caché L3', 'L3 cache', 'Cache L3', 'Cache L3', 'Cache L3', 'L3 缓存', 'L3 キャッシュ', 'L3 캐시'],
    base_ghz: ['Frecuencia base', 'Base frequency', 'Fréquence de base', 'Frequenza base', 'Frequência base', '基础频率', '基本周波数', '기본 주파수'],
    max_ghz: ['Frecuencia máxima', 'Maximum frequency', 'Fréquence maximale', 'Frequenza massima', 'Frequência máxima', '最高频率', '最大周波数', '최대 주파수'],
    microcode: ['Microcódigo', 'Microcode', 'Microcode', 'Microcodice', 'Microcódigo', '微码', 'マイクロコード', '마이크로코드'],
    uptime: ['Tiempo encendido', 'Uptime', 'Durée de fonctionnement', 'Tempo di attività', 'Tempo de atividade', '运行时间', '稼働時間', '가동 시간'],
    virtualization_supported: ['Virtualización: soporte de CPU', 'Virtualization: CPU support', 'Virtualisation : prise en charge CPU', 'Virtualizzazione: supporto CPU', 'Virtualização: suporte da CPU', '虚拟化：CPU 支持', '仮想化：CPU の対応', '가상화: CPU 지원'],
    virtualization_firmware: ['Virtualización: estado en firmware', 'Virtualization: firmware state', 'Virtualisation : état du micrologiciel', 'Virtualizzazione: stato firmware', 'Virtualização: estado no firmware', '虚拟化：固件状态', '仮想化：ファームウェアの状態', '가상화: 펌웨어 상태'],
    virtualization_nested: ['KVM anidado', 'Nested KVM', 'KVM imbriqué', 'KVM annidato', 'KVM aninhado', '嵌套 KVM', 'ネストされた KVM', '중첩 KVM'],
    unknown: ['No disponible', 'Not available', 'Indisponible', 'Non disponibile', 'Não disponível', '不可用', '利用不可', '사용 불가'],
    yes: ['Sí', 'Yes', 'Oui', 'Sì', 'Sim', '是', 'はい', '예'],
    no: ['No', 'No', 'Non', 'No', 'Não', '否', 'いいえ', '아니요'],
    source: ['Fuente: {source}', 'Source: {source}', 'Source : {source}', 'Fonte: {source}', 'Fonte: {source}', '来源：{source}', '情報源：{source}', '출처: {source}'],
    uptime_value: ['{days} d {hours} h {minutes} min', '{days} d {hours} h {minutes} min', '{days} j {hours} h {minutes} min', '{days} g {hours} h {minutes} min', '{days} d {hours} h {minutes} min', '{days} 天 {hours} 小时 {minutes} 分钟', '{days} 日 {hours} 時間 {minutes} 分', '{days}일 {hours}시간 {minutes}분'],
  };
  const TEXT = Object.fromEntries(Object.entries(WORDS).map(([key, values]) =>
    ['cpu.info.' + key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));

  function text(key, translate, vars) {
    const full = 'cpu.info.' + key;
    const value = typeof translate === 'function' ? translate(full, vars) : null;
    return (value && value !== full ? value : TEXT[full].en)
      .replace(/\{(\w+)\}/g, (match, name) => vars?.[name] ?? match);
  }

  const validNumber = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const nonempty = (value) => typeof value === 'string' && value.trim() ? value : null;

  function viewModel(snapshot, translate = root && root.t) {
    const cpu = snapshot?.cpu || {};
    const info = cpu.info || {};
    const sources = info.source || {};
    const unknown = text('unknown', translate);
    const rows = [];
    const add = (key, value, sourceKey) => rows.push({ key, label: text(key, translate), value: value ?? unknown,
      source: nonempty(sources[key]) || nonempty(sources[sourceKey]) || '' });
    const number = (value) => validNumber(value) ? String(value) : null;
    add('model', nonempty(info.model) || nonempty(cpu.model));
    for (const key of ['sockets', 'physical_cores', 'logical_cpus', 'performance_cores', 'efficiency_cores']) {
      add(key, Number.isInteger(info[key]) ? number(info[key]) : null, 'topology');
    }
    for (const key of ['l1d', 'l1i', 'l2', 'l3']) {
      const kib = info.cache_totals_kib?.[key];
      add(key, validNumber(kib) ? (kib >= 1024 ? Number((kib / 1024).toFixed(2)) + ' MiB' : kib + ' KiB') : null,
        nonempty(sources.cache_totals_kib) ? 'cache_totals_kib' : 'caches');
    }
    for (const key of ['base_ghz', 'max_ghz']) add(key, validNumber(info[key]) ? info[key].toFixed(2) + ' GHz' : null, 'cpufreq');
    add('microcode', nonempty(info.microcode));
    const seconds = snapshot?.sys?.uptime_s;
    add('uptime', validNumber(seconds) ? text('uptime_value', translate,
      { days: Math.floor(seconds / 86400), hours: Math.floor(seconds / 3600) % 24, minutes: Math.floor(seconds / 60) % 60 }) : null);
    for (const [key, field] of [['virtualization_supported', 'supported'], ['virtualization_firmware', 'firmware_enabled'], ['virtualization_nested', 'nested']]) {
      const value = info.virtualization?.[field];
      add(key, typeof value === 'boolean' ? text(value ? 'yes' : 'no', translate) : null,
        nonempty(sources['virtualization.' + field]) ? 'virtualization.' + field : 'virtualization');
    }
    return rows;
  }

  function render(snapshot, translate = root && root.t) {
    const esc = (root ? root.RogUiUtils : require('./ui-utils.js')).escapeHtml;
    return '<dl class="cpu-info-list">' + viewModel(snapshot, translate).map((row) =>
      `<div class="cpu-info-row" data-cpu-info="${row.key}"><dt>${esc(row.label)}</dt>` +
      `<dd>${esc(row.value)}${row.source ? `<small>${esc(text('source', translate, { source: row.source }))}</small>` : ''}</dd></div>`).join('') + '</dl>';
  }

  function tabAfterKey(key, selected) {
    if (key === 'Home') return 'grid';
    if (key === 'End') return 'info';
    if (key === 'ArrowLeft' || key === 'ArrowRight') return selected === 'grid' ? 'info' : 'grid';
    return null;
  }

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);
  const api = { viewModel, render, tabAfterKey };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogCpuInfo = api;
})(typeof window !== 'undefined' ? window : null);
