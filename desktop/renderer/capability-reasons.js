/* Motivos de disponibilidad: códigos estables y compatibilidad con snapshots anteriores. */
(function (root) {
  'use strict';

  const REASONS = {
    internal_keyboard_unsupported: {
      es: 'No compatible con el teclado interno; un teclado externo con zonas mediante OpenRGB puede admitirlo.',
      en: 'not supported by the internal keyboard; an external zoned keyboard via OpenRGB can support it',
      fr: 'Non pris en charge par le clavier interne ; un clavier externe à zones via OpenRGB peut le prendre en charge.',
      it: 'Non supportato dalla tastiera interna; una tastiera esterna a zone tramite OpenRGB può supportarlo.',
      pt: 'Não suportado pelo teclado interno; um teclado externo com zonas via OpenRGB pode suportá-lo.',
      zh: '内置键盘不支持此模式；通过 OpenRGB 连接的分区外接键盘可能支持。',
      ja: '内蔵キーボードは非対応です。OpenRGB 経由のゾーン対応外部キーボードで利用できる場合があります。',
      ko: '내장 키보드에서 지원하지 않습니다. OpenRGB를 통한 구역별 외장 키보드에서는 지원할 수 있습니다.',
    },
    external_keyboard_required: {
      es: 'Próximamente; requiere un teclado externo mediante OpenRGB.',
      en: 'coming later; requires an external keyboard via OpenRGB',
      fr: 'À venir ; nécessite un clavier externe via OpenRGB.',
      it: 'In arrivo; richiede una tastiera esterna tramite OpenRGB.',
      pt: 'Em breve; requer um teclado externo via OpenRGB.',
      zh: '即将推出；需要通过 OpenRGB 连接外接键盘。',
      ja: '今後対応予定です。OpenRGB 経由の外部キーボードが必要です。',
      ko: '추후 지원 예정입니다. OpenRGB를 통한 외장 키보드가 필요합니다.',
    },
    asusctl_unavailable: {
      es: 'Estado desconocido: asusctl no responde.',
      en: 'unknown state — asusctl is not responding',
      fr: 'État inconnu : asusctl ne répond pas.',
      it: 'Stato sconosciuto: asusctl non risponde.',
      pt: 'Estado desconhecido: asusctl não responde.',
      zh: '状态未知：asusctl 未响应。',
      ja: '状態不明：asusctl が応答していません。',
      ko: '상태를 알 수 없습니다. asusctl이 응답하지 않습니다.',
    },
    pipewire_unavailable: {
      es: 'PipeWire / pw-record no está disponible.',
      en: 'PipeWire / pw-record unavailable',
      fr: 'PipeWire / pw-record indisponible.',
      it: 'PipeWire / pw-record non disponibile.',
      pt: 'PipeWire / pw-record indisponível.',
      zh: 'PipeWire / pw-record 不可用。',
      ja: 'PipeWire / pw-record を利用できません。',
      ko: 'PipeWire / pw-record를 사용할 수 없습니다.',
    },
    nvml_unavailable: {
      es: 'NVML no está disponible. Comprueba que el controlador NVIDIA esté cargado y reinicia la aplicación cuando esté activo.',
      en: 'NVML unavailable (is the NVIDIA driver loaded?). Restart the app when the driver is active.',
      fr: 'NVML indisponible. Vérifiez que le pilote NVIDIA est chargé et redémarrez l’application lorsqu’il est actif.',
      it: 'NVML non disponibile. Verifica che il driver NVIDIA sia caricato e riavvia l’applicazione quando è attivo.',
      pt: 'NVML indisponível. Verifique se o controlador NVIDIA está carregado e reinicie a aplicação quando estiver ativo.',
      zh: 'NVML 不可用。请确认已加载 NVIDIA 驱动，并在驱动启用后重启应用。',
      ja: 'NVML を利用できません。NVIDIA ドライバーの読み込みを確認し、有効になったらアプリを再起動してください。',
      ko: 'NVML을 사용할 수 없습니다. NVIDIA 드라이버가 로드되었는지 확인하고 활성화된 후 앱을 다시 시작하세요.',
    },
  };
  const LEGACY_CODES = Object.fromEntries(Object.entries(REASONS).map(([code, text]) => [text.en, code]));

  function reasonText(capability, fallback = '', translate = root && root.t) {
    const legacy = typeof capability?.reason === 'string' ? capability.reason : '';
    const code = Object.hasOwn(REASONS, capability?.reason_code) ? capability.reason_code
      : (Object.hasOwn(LEGACY_CODES, legacy) ? LEGACY_CODES[legacy] : null);
    if (code) {
      const key = 'capability.reason.' + code;
      const translated = typeof translate === 'function' ? translate(key) : null;
      return translated && translated !== key ? translated : REASONS[code].en;
    }
    return legacy || fallback;
  }

  if (root && root.i18n && typeof root.i18n.register === 'function') {
    root.i18n.register(Object.fromEntries(Object.entries(REASONS).map(([code, text]) => ['capability.reason.' + code, text])));
  }
  const api = { reasonText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogCapabilityReasons = api;
})(typeof window !== 'undefined' ? window : null);
