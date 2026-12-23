/* ===================================================================
   CENTRO DE PODER — power.js
   UI del modal #power-modal: control de potencia CPU/GPU.
   Archivo propio de A-POWER-UI — no tocar app.js ni update().
   =================================================================== */

(function () {
  'use strict';

  /* ---- helpers locales ---- */
  const $ = (id) => document.getElementById(id);

  // window.t/window.i18n SIEMPRE existen (stub seguro de A4 si aún no implementa).
  // tf(): traduce la clave; si todavía no está cableada en i18n.js (devuelve la
  // propia clave), cae al texto español de respaldo. Acepta vars opcionales.
  const t = (key, vars) => (typeof window.t === 'function' ? window.t(key, vars) : key);
  function tf(key, esFallback, vars) {
    if (typeof window.t !== 'function') {
      return interpolate(esFallback, vars);
    }
    const out = window.t(key, vars);
    // si el motor devolvió la clave intacta, no hay traducción → usar fallback es
    if (out === key) return interpolate(esFallback, vars);
    return out;
  }
  function interpolate(str, vars) {
    if (!vars || typeof vars !== 'object') return str;
    return String(str).replace(/\{(\w+)\}/g, (_, k) =>
      (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  }

  /* ================================================================
     REGISTRO i18n PROPIO (A-POWER-UI) — formato { clave: { es, en, … } }.
     Registramos aquí TODAS las claves nuevas de este módulo para que la UI
     funcione aunque el orquestador todavía no las consolide en i18n.js.
     El motor cae a 'es' si falta un idioma, así que es+en bastan; añadimos
     traducciones reales donde el texto es corto/visible. NO toca i18n.js.
  ================================================================= */
  (function registerPowerUiKeys() {
    if (!window.i18n || typeof window.i18n.register !== 'function') return;
    const D = {
      // --- cabecera / botón avanzado / rieles ---
      'power.advancedBtn': { es: 'Avanzado', en: 'Advanced', fr: 'Avancé', it: 'Avanzate', pt: 'Avançado', zh: '高级', ja: '詳細設定', ko: '고급' },
      'power.safetyRails': {
        es: 'Tu equipo está protegido: cada valor se recorta al rango seguro de tu dispositivo (doble recorte en la app y de nuevo en el firmware). El firmware impone sus propios topes y nada se aplica sin tu confirmación.',
        en: 'Your machine is protected: every value is clamped to your device’s safe range (double clamp, in the app and again in firmware). The firmware enforces its own limits and nothing is applied without your confirmation.',
      },
      // --- franja de peligro ---
      'power.danger.heading': { es: 'Peligro: revisa qué vas a mover', en: 'Danger: review what you’re about to change' },
      'power.danger.moved': { es: 'Moviste {label} {from}→{to} {unit}', en: 'You moved {label} {from}→{to} {unit}' },
      'power.danger.beyondSafe': {
        es: 'Fuera del rango seguro: requiere confirmación adicional al aplicar.',
        en: 'Outside the safe range: requires extra confirmation when applying.',
      },
      'power.danger.railsNote': {
        es: 'Cada valor se recorta al rango seguro de tu dispositivo y el firmware impone sus propios topes. Si algo falla, reinicia y usa Reset a fábrica.',
        en: 'Every value is clamped to your device’s safe range and the firmware enforces its own caps. If something goes wrong, reboot and use Factory Reset.',
      },
      // consecuencias — subir mucho
      'power.danger.pl1.up': { es: 'PL1 muy alto: la CPU se mantiene caliente bajo carga larga; más calor y ventiladores al máximo. El firmware hará throttling si se pasa.', en: 'PL1 too high: the CPU stays hot under sustained load; more heat and fans at max. The firmware will throttle if it goes too far.' },
      'power.danger.pl2.up': { es: 'PL2 muy alto: picos de temperatura más fuertes que pueden disparar throttling y ruido de ventiladores.', en: 'PL2 too high: sharper temperature spikes that can trigger throttling and fan noise.' },
      'power.danger.dynamic_boost.up': { es: 'Dynamic Boost muy alto: la GPU consume más y se calienta más; en chasis delgados puede activar throttling antes.', en: 'Dynamic Boost too high: the GPU draws more and runs hotter; in thin chassis it may throttle sooner.' },
      'power.danger.thermal_target.up': { es: 'Techo térmico muy alto: la GPU correrá más caliente de forma sostenida; mayor desgaste térmico a largo plazo.', en: 'Thermal ceiling too high: the GPU will run hotter sustained; more long-term thermal wear.' },
      'power.danger.base_clock_offset.up': { es: 'Offset de reloj base muy alto (overclock): inestabilidad, artefactos en pantalla y cuelgues; en casos extremos puede dañar la GPU.', en: 'Base clock offset too high (overclock): instability, on-screen artifacts and crashes; in extreme cases it can damage the GPU.' },
      'power.danger.mem_clock_offset.up': { es: 'Offset de memoria muy alto: errores de textura (artefactos) y cierres de juego si la VRAM no aguanta.', en: 'Memory offset too high: texture errors (artifacts) and game crashes if the VRAM can’t keep up.' },
      // consecuencias — bajar mucho
      'power.danger.pl1.down': { es: 'PL1 muy bajo: la CPU rinde notablemente menos en cargas largas (compilar, render, juegos pesados).', en: 'PL1 too low: the CPU performs noticeably worse on sustained loads (compiling, rendering, heavy games).' },
      'power.danger.pl2.down': { es: 'PL2 muy bajo (por debajo de PL1): la ráfaga deja de tener efecto; aperturas y picos se sienten lentos.', en: 'PL2 too low (below PL1): the burst stops having effect; launches and spikes feel slow.' },
      'power.danger.dynamic_boost.down': { es: 'Dynamic Boost muy bajo: menos FPS en juegos donde la GPU podría tomar vatios extra de la CPU.', en: 'Dynamic Boost too low: fewer FPS in games where the GPU could borrow extra watts from the CPU.' },
      'power.danger.thermal_target.down': { es: 'Techo térmico muy bajo: la GPU hará throttling antes y perderás rendimiento en picos.', en: 'Thermal ceiling too low: the GPU will throttle sooner and you’ll lose performance on spikes.' },
      'power.danger.base_clock_offset.down': { es: 'Offset de reloj base muy bajo (undervolt agresivo): el sistema puede congelarse, apagarse o reiniciarse. Recuperable reiniciando.', en: 'Base clock offset too low (aggressive undervolt): the system may freeze, power off or reboot. Recoverable by rebooting.' },
      'power.danger.mem_clock_offset.down': { es: 'Offset de memoria muy bajo: pérdida de ancho de banda y menos rendimiento en juegos que saturan la VRAM.', en: 'Memory offset too low: bandwidth loss and lower performance in games that saturate the VRAM.' },
      // --- confirmación al aplicar ---
      'power.confirm.title': { es: 'CENTRO DE PODER — Confirmar cambios', en: 'POWER CENTER — Confirm changes' },
      'power.confirm.onlyChanged': { es: 'Vas a aplicar SOLO estos cambios:', en: 'You’re applying ONLY these changes:' },
      'power.confirm.rails': {
        es: 'Los valores van acotados a los rangos seguros de tu dispositivo (doble recorte) y el firmware impone sus propios topes. Si algo falla, reinicia y usa Reset a fábrica; estos cambios no sobreviven a un apagón forzado.',
        en: 'Values are clamped to your device’s safe ranges (double clamp) and the firmware enforces its own caps. If something fails, reboot and use Factory Reset; these changes don’t survive a forced power-off.',
      },
      'power.confirm.question': { es: '¿Aplicar?', en: 'Apply?' },
      'power.confirm.beyondTitle': { es: 'CONFIRMACIÓN ADICIONAL — Fuera del rango seguro', en: 'EXTRA CONFIRMATION — Outside the safe range' },
      'power.confirm.beyondBody': {
        es: 'Estos valores superan el rango seguro recomendado para tu dispositivo. El riesgo de inestabilidad o daño es MAYOR:',
        en: 'These values exceed the recommended safe range for your device. The risk of instability or damage is HIGHER:',
      },
      'power.confirm.beyondQuestion': { es: '¿Aplicar fuera del rango seguro?', en: 'Apply outside the safe range?' },
      // --- panel avanzado ---
      'power.advanced.intro': {
        es: '¿No quieres complicarte? La mayoría solo activa el Guardián (abajo) y listo. El modo avanzado es para quien quiere afinar a mano: elige marca y componente, busca tu modelo y abre la documentación oficial de undervolt/overclock. Estos límites varían por modelo; consulta siempre la fuente oficial antes de salir del rango seguro.',
        en: 'Don’t want the hassle? Most people just turn on the Guardian (below) and that’s it. Advanced mode is for hand-tuning: pick a brand and component, search your model and open the official undervolt/overclock docs. These limits vary by model; always check the official source before leaving the safe range.',
      },
      'power.advanced.unavailable': {
        es: 'La base de documentación de dispositivos aún no está disponible. Igual puedes ajustar dentro de los rangos seguros detectados para tu equipo.',
        en: 'The device documentation database isn’t available yet. You can still adjust within the safe ranges detected for your machine.',
      },
      'power.advanced.brand': { es: 'Marca', en: 'Brand', fr: 'Marque', it: 'Marca', pt: 'Marca', zh: '品牌', ja: 'メーカー', ko: '브랜드' },
      'power.advanced.component': { es: 'Componente', en: 'Component', fr: 'Composant', it: 'Componente', pt: 'Componente', zh: '组件', ja: 'コンポーネント', ko: '구성요소' },
      'power.advanced.safeRangeRules': { es: 'Rangos seguros', en: 'Safe ranges' },
      'power.advanced.officialDocs': { es: 'Documentación oficial', en: 'Official documentation' },
      'power.advanced.source': { es: 'Fuente', en: 'Source' },
      'power.advanced.ack': { es: 'Entiendo los riesgos', en: 'I understand the risks', fr: 'Je comprends les risques', it: 'Capisco i rischi', pt: 'Entendo os riscos', zh: '我了解风险', ja: 'リスクを理解しました', ko: '위험을 이해합니다' },
      'power.advanced.needAck': { es: 'Marca "Entiendo los riesgos" en el panel Avanzado para aplicar.', en: 'Tick “I understand the risks” in the Advanced panel to apply.' },
      'power.advanced.cc.cpuLaptop': { es: 'CPU (portátil)', en: 'CPU (laptop)' },
      'power.advanced.cc.cpuDesktop': { es: 'CPU (escritorio)', en: 'CPU (desktop)' },
      'power.advanced.cc.gpuLaptop': { es: 'GPU (portátil)', en: 'GPU (laptop)' },
      'power.advanced.cc.gpuDesktop': { es: 'GPU (escritorio)', en: 'GPU (desktop)' },
      'power.advanced.model': { es: 'Modelo / SKU', en: 'Model / SKU' },
      'power.advanced.modelPlaceholder': { es: 'Buscar: RTX 4080, 14900HX, Legion...', en: 'Search: RTX 4080, 14900HX, Legion...' },
      'power.advanced.matches': { es: 'Coincidencias', en: 'Matches' },
      'power.advanced.noMatches': { es: 'Sin coincidencias. Usa marca/componente o agrega una entrada oficial a device_docs.json.', en: 'No matches. Use brand/component or add an official entry to device_docs.json.' },
      'power.advanced.showSupported': { es: 'Ver soportados', en: 'Show supported' },
      'power.advanced.hideSupported': { es: 'Ocultar soportados', en: 'Hide supported' },
      'power.advanced.supportedSummary': { es: '{count} entradas actuales en la base de documentación.', en: '{count} current entries in the documentation database.' },
      'power.advanced.models': { es: 'Modelos / familias', en: 'Models / families' },
      'power.advanced.allVendors': { es: 'Todas las marcas', en: 'All brands' },
      'power.modal_sub': {
        es: 'Límites de potencia de CPU y GPU. Cada cambio pide tu contraseña.',
        en: 'CPU and GPU power limits. Every change asks for your password.',
        fr: 'Limites de puissance CPU et GPU. Chaque changement demande votre mot de passe.',
        it: 'Limiti di potenza CPU e GPU. Ogni modifica richiede la password.',
        pt: 'Limites de potência da CPU e GPU. Cada alteração pede a sua senha.',
        zh: 'CPU 和 GPU 功耗限制。每次更改都需要密码。',
        ja: 'CPU と GPU の電力制限です。変更のたびにパスワードが必要です。',
        ko: 'CPU 및 GPU 전력 제한입니다. 변경할 때마다 비밀번호가 필요합니다.',
      },
      'power.tab_guardian': { es: 'GUARDIÁN', en: 'GUARDIAN', fr: 'GARDIEN', it: 'GUARDIANO', pt: 'GUARDIÃO', zh: '守护', ja: 'ガーディアン', ko: '가디언' },
      'power.tab_cpu': { es: 'CPU', en: 'CPU', fr: 'CPU', it: 'CPU', pt: 'CPU', zh: 'CPU', ja: 'CPU', ko: 'CPU' },
      'power.tab_gpu': { es: 'GPU', en: 'GPU', fr: 'GPU', it: 'GPU', pt: 'GPU', zh: 'GPU', ja: 'GPU', ko: 'GPU' },
      'power.guardian.title': { es: 'GUARDIÁN CPU/GPU', en: 'CPU/GPU GUARDIAN', fr: 'GARDIEN CPU/GPU', it: 'GUARDIANO CPU/GPU', pt: 'GUARDIÃO CPU/GPU', zh: 'CPU/GPU 守护', ja: 'CPU/GPU ガーディアン', ko: 'CPU/GPU 가디언' },
      'power.guardian.desc': {
        es: 'Automático conservador: mantiene CPU y GPU bajo los techos elegidos. Primero sube ventiladores/perfil térmico; si no basta, baja Dynamic Boost y PL2. Respeta el límite configurado en Ventiladores.',
        en: 'Conservative automatic mode: keeps CPU and GPU under your chosen ceilings. It raises fans/thermal profile first; if that is not enough, it lowers Dynamic Boost and PL2. It respects the limit set in Fans.',
        fr: 'Mode automatique conservateur : maintient CPU et GPU sous les plafonds choisis. Il augmente d’abord les ventilateurs/profil thermique ; si cela ne suffit pas, il baisse Dynamic Boost et PL2. Il respecte le plafond de ventilateurs configuré dans Ventilateurs.',
        it: 'Modalità automatica conservativa: mantiene CPU e GPU sotto le soglie scelte. Prima aumenta ventole/profilo termico; se non basta, abbassa Dynamic Boost e PL2. Rispetta il limite ventole configurato in Ventole.',
        pt: 'Modo automático conservador: mantém CPU e GPU abaixo dos tetos escolhidos. Primeiro sobe ventoinhas/perfil térmico; se não bastar, reduz Dynamic Boost e PL2. Respeita o limite de ventoinhas configurado em Ventoinhas.',
        zh: '保守自动模式：让 CPU 和 GPU 保持在所选温度上限以下。先提高风扇/散热配置；如果仍不够，再降低 Dynamic Boost 和 PL2。会遵守“风扇”中配置的风扇上限。',
        ja: '保守的な自動モード: CPU と GPU を選択した上限以下に保ちます。まずファン/サーマルプロファイルを上げ、それでも足りなければ Dynamic Boost と PL2 を下げます。ファンで設定した上限を尊重します。',
        ko: '보수적인 자동 모드: CPU와 GPU를 선택한 상한 아래로 유지합니다. 먼저 팬/열 프로파일을 올리고, 부족하면 Dynamic Boost와 PL2를 낮춥니다. 팬에서 설정한 팬 상한을 따릅니다.',
      },
      'power.guardian.modeLabel': { es: 'Modo', en: 'Mode', fr: 'Mode', it: 'Modalità', pt: 'Modo', zh: '模式', ja: 'モード', ko: '모드' },
      'power.guardian.modeProtection': { es: 'Protección', en: 'Protection', fr: 'Protection', it: 'Protezione', pt: 'Proteção', zh: '保护', ja: '保護', ko: '보호' },
      'power.guardian.modeGaming': { es: 'Gaming', en: 'Gaming', fr: 'Jeu', it: 'Gaming', pt: 'Gaming', zh: '游戏', ja: 'ゲーム', ko: '게이밍' },
      'power.guardian.modeProtectionTip': {
        es: 'Sube ventiladores y, si el calor persiste, recorta Dynamic Boost/PL2 para proteger el equipo. Uso general.',
        en: 'Raises fans and, if heat persists, trims Dynamic Boost/PL2 to protect the machine. General use.',
        fr: 'Augmente les ventilateurs puis, si la chaleur persiste, réduit Dynamic Boost/PL2 pour protéger la machine. Usage général.',
        it: 'Aumenta le ventole e, se il calore persiste, riduce Dynamic Boost/PL2 per proteggere il computer. Uso generale.',
        pt: 'Sobe as ventoinhas e, se o calor persistir, reduz Dynamic Boost/PL2 para proteger o equipamento. Uso geral.',
        zh: '提高风扇转速；如果温度仍然过高，则降低 Dynamic Boost/PL2 以保护设备。适合日常使用。',
        ja: 'ファンを上げ、熱が続く場合は Dynamic Boost/PL2 を下げて本体を保護します。通常用途向け。',
        ko: '팬을 올리고 열이 계속되면 장비 보호를 위해 Dynamic Boost/PL2를 낮춥니다. 일반 사용용.',
      },
      'power.guardian.modeGamingTip': {
        es: 'Solo ventiladores, hasta el límite: nunca recorta potencia, así no hay thermal throttling mientras juegas. Techos altos (95°C/87°C).',
        en: 'Fans only, up to the limit: never cuts power, so it avoids thermal throttling while you play. High ceilings (95°C/87°C).',
        fr: 'Ventilateurs seulement, jusqu’au plafond : ne réduit jamais la puissance, pour éviter le throttling thermique en jeu. Plafonds hauts (95 °C/87 °C).',
        it: 'Solo ventole fino al limite: non taglia mai la potenza, così evita il throttling termico mentre giochi. Soglie alte (95 °C/87 °C).',
        pt: 'Só ventoinhas até ao limite: nunca corta potência, evitando throttling térmico enquanto joga. Tetos altos (95 °C/87 °C).',
        zh: '仅提高风扇到上限：绝不削减功耗，以避免游戏时热降频。高温度上限（95°C/87°C）。',
        ja: 'ファンのみを上限まで使用: 電力は削らないため、プレイ中の熱スロットリングを避けます。高めの上限（95°C/87°C）。',
        ko: '팬만 상한까지 사용: 전력을 줄이지 않아 게임 중 열 스로틀링을 피합니다. 높은 상한(95°C/87°C).',
      },
      'power.guardian.cpuCeiling': { es: 'Techo CPU', en: 'CPU ceiling', fr: 'Plafond CPU', it: 'Soglia CPU', pt: 'Teto CPU', zh: 'CPU 上限', ja: 'CPU 上限', ko: 'CPU 상한' },
      'power.guardian.gpuCeiling': { es: 'Techo GPU', en: 'GPU ceiling', fr: 'Plafond GPU', it: 'Soglia GPU', pt: 'Teto GPU', zh: 'GPU 上限', ja: 'GPU 上限', ko: 'GPU 상한' },
      'power.guardian.gamingCap': { es: 'Límite de ventiladores en Gaming', en: 'Gaming fan limit', fr: 'Plafond ventilateurs Jeu', it: 'Limite ventole Gaming', pt: 'Limite de ventoinhas Gaming', zh: '游戏风扇上限', ja: 'ゲーム時ファン上限', ko: '게이밍 팬 상한' },
      'power.guardian.gamingCapHint': {
        es: 'Solo en Gaming: los ventiladores pueden subir hasta este límite (por defecto, el máximo medido). Súbelo para enfriar más; bájalo por ruido.',
        en: 'Gaming only: fans may rise up to this limit (by default, the measured maximum). Raise it for more cooling; lower it for less noise.',
        fr: 'Jeu seulement : les ventilateurs peuvent monter jusqu’à ce plafond (par défaut = maximum mesuré). Montez-le pour refroidir plus ; baissez-le pour moins de bruit.',
        it: 'Solo Gaming: le ventole possono salire fino a questo limite (default = massimo misurato). Alzalo per raffreddare di più; abbassalo per meno rumore.',
        pt: 'Só em Gaming: as ventoinhas podem subir até este limite (padrão = máximo medido). Aumente para arrefecer mais; reduza para menos ruído.',
        zh: '仅游戏模式：风扇可升至此上限（默认=实测最大值）。调高可增强散热；调低可减少噪声。',
        ja: 'ゲーム時のみ: ファンはこの上限まで上がります（既定=実測最大）。冷却重視なら上げ、静音重視なら下げます。',
        ko: '게이밍에서만: 팬이 이 상한까지 올라갈 수 있습니다(기본값=실측 최대). 냉각을 더 원하면 올리고, 소음을 줄이려면 낮추세요.',
      },
      'power.guardian.gamingCapSaved': { es: 'Límite en Gaming: {v} RPM ✓', en: 'Gaming limit: {v} RPM ✓', fr: 'Plafond Jeu : {v} RPM ✓', it: 'Limite Gaming: {v} RPM ✓', pt: 'Limite Gaming: {v} RPM ✓', zh: '游戏上限：{v} RPM ✓', ja: 'ゲーム上限: {v} RPM ✓', ko: '게이밍 상한: {v} RPM ✓' },
      'power.guardian.sim': { es: 'Simulación (no toca el hardware)', en: 'Simulation (does not touch the hardware)', fr: 'Simulation (ne touche pas au matériel)', it: 'Simulazione (non tocca l’hardware)', pt: 'Simulação (não toca no hardware)', zh: '模拟（不改动硬件）', ja: 'シミュレーション（ハードウェアには触れません）', ko: '시뮬레이션(하드웨어를 건드리지 않음)' },
      'power.guardian.simHint': { es: 'Recomendado la primera vez: el guardián solo anota qué haría, en Última decisión. Desactívala para que recorte potencia de verdad.', en: 'Recommended the first time: the guardian only notes what it would do, under Last decision. Turn it off to let it really cut power.', fr: 'Recommandé la première fois : le gardien note seulement ce qu’il ferait (journal et dernière décision). Désactivez-le pour qu’il réduise vraiment la puissance.', it: 'Consigliato la prima volta: il guardiano registra solo ciò che farebbe (journal e ultima decisione). Disattivalo per ridurre davvero la potenza.', pt: 'Recomendado na primeira vez: o guardião só regista o que faria (journal e última decisão). Desative para cortar potência a sério.', zh: '首次建议开启：守护只记录它会做什么（日志与最近决策）。关闭后才会真正限制功率。', ja: '初回は推奨：ガーディアンは実行する内容を記録するだけです（ジャーナルと直近の判断）。オフにすると実際に電力を制限します。', ko: '처음에는 권장: 가디언은 수행할 작업만 기록합니다(저널 및 마지막 결정). 끄면 실제로 전력을 제한합니다.' },
      'power.guardian.lastDecision': { es: 'Última decisión', en: 'Last decision', fr: 'Dernière décision', it: 'Ultima decisione', pt: 'Última decisão', zh: '最近决策', ja: '直近の判断', ko: '마지막 결정' },
      'power.guardian.simulated': { es: 'simulada', en: 'simulated', fr: 'simulée', it: 'simulata', pt: 'simulada', zh: '模拟', ja: 'シミュレーション', ko: '시뮬레이션' },
      'power.guardian.fanCap': { es: 'Límite de ventiladores', en: 'Fan limit', fr: 'Plafond des ventilateurs', it: 'Limite ventole', pt: 'Limite de ventoinhas', zh: '风扇上限', ja: 'ファン上限', ko: '팬 상한' },
      'power.guardian.fanCapBody': { es: 'El guardián usa el límite que ya fijaste en Ventiladores. Bájalo si quieres menos ruido; súbelo si quieres más protección térmica.', en: 'The guardian uses the limit already set in Fans. Lower it for less noise; raise it for more thermal protection.', fr: 'Le gardien utilise le plafond global déjà configuré dans Ventilateurs. Baissez-le pour moins de bruit ; montez-le pour plus de protection thermique.', it: 'Il guardiano usa il limite globale già configurato in Ventole. Abbassalo per meno rumore; alzalo per più protezione termica.', pt: 'O guardião usa o limite global já configurado em Ventoinhas. Reduza esse limite para menos ruído; aumente para mais proteção térmica.', zh: '守护模式使用已在“风扇”中配置的全局上限。降低可减少噪声；提高可增强热保护。', ja: 'ガーディアンは「ファン」で設定済みのグローバル上限を使います。静音には下げ、熱保護には上げてください。', ko: '가디언은 팬에서 이미 설정한 전역 상한을 사용합니다. 소음을 줄이려면 낮추고, 열 보호를 강화하려면 올리세요.' },
      'power.guardian.cost': { es: 'Costo estimado', en: 'Estimated cost', fr: 'Coût estimé', it: 'Costo stimato', pt: 'Custo estimado', zh: '估算成本', ja: '推定コスト', ko: '예상 비용' },
      'power.guardian.costBody': { es: 'Con los watts actuales del stream, una hora costaría aprox. {cost}. Edita el precio por kWh si tu tarifa es distinta.', en: 'Using the current watts in the stream, one hour would cost about {cost}. Edit the kWh price if your tariff is different.', fr: 'Avec les watts actuels du flux, une heure coûterait environ {cost}. Modifiez le prix du kWh si votre tarif diffère.', it: 'Con i watt attuali dello stream, un’ora costerebbe circa {cost}. Modifica il prezzo per kWh se la tua tariffa è diversa.', pt: 'Com os watts atuais do stream, uma hora custaria cerca de {cost}. Edite o preço por kWh se a sua tarifa for diferente.', zh: '按当前数据流中的功耗，一小时约需 {cost}。如果电价不同，请编辑每 kWh 价格。', ja: '現在のストリームのワット数では、1時間あたり約 {cost} です。料金が異なる場合は kWh 単価を編集してください。', ko: '현재 스트림의 와트 기준으로 1시간 비용은 약 {cost}입니다. 요금이 다르면 kWh 가격을 수정하세요.' },
      // --- reset / errores / acciones (fallbacks; pueden ya existir en CORE) ---
      'power.reset.title': { es: 'RESET A FÁBRICA', en: 'FACTORY RESET' },
      'power.reset.body': {
        es: 'Restaura los límites de potencia a los valores con los que vino tu equipo, detectados y guardados la primera vez que abriste la app.',
        en: 'Restores the power limits to the values your machine shipped with, detected and saved the first time you opened the app.',
      },
      'power.reset.question': { es: '¿Continuar?', en: 'Continue?' },
      'power.reset': { es: 'RESET A FÁBRICA', en: 'FACTORY RESET' },
      'power.resetting': { es: 'RESETEANDO…', en: 'RESETTING…' },
      'power.apply': { es: 'APLICAR', en: 'APPLY' },
      'power.applying': { es: 'APLICANDO…', en: 'APPLYING…' },
      'power.notAvailableConfig': { es: 'No disponible en esta configuración', en: 'Not available in this configuration' },
      'power.consentRecover': { es: 'Si el sistema se cuelga tras aplicar, reinicia.', en: 'If the system hangs after applying, reboot.' },
    };
    try { window.i18n.register(D); } catch (_) { /* nunca bloquea la UI */ }
    // --- traducciones fr/it/pt/zh/ja/ko (fusionadas sobre D; es/en arriba) ---
    const D6 = {
      'power.safetyRails': { fr: 'Votre machine est protégée : chaque valeur est bornée à la plage sûre de votre appareil (double limitation, dans l’application puis dans le firmware). Le firmware impose ses propres limites et rien n’est appliqué sans votre confirmation.', it: 'Il tuo computer è protetto: ogni valore viene limitato all’intervallo sicuro del tuo dispositivo (doppio limite, nell’app e di nuovo nel firmware). Il firmware impone i propri limiti e nulla viene applicato senza la tua conferma.', pt: 'Seu equipamento está protegido: cada valor é limitado ao intervalo seguro do dispositivo (duplo limite, no app e novamente no firmware). O firmware impõe os seus próprios limites e nada é aplicado sem a sua confirmação.', zh: '您的设备受到保护：每个数值都会被限制在设备的安全范围内（应用和固件双重限制）。固件有自己的上限，未经您确认不会应用任何更改。', ja: '本体は保護されています。すべての値はデバイスの安全範囲内に制限されます（アプリとファームウェアでの二重の制限）。ファームウェアには独自の上限があり、確認なしに適用されることはありません。', ko: '기기는 보호됩니다. 모든 값은 기기의 안전 범위로 제한됩니다(앱과 펌웨어에서 이중 제한). 펌웨어는 자체 한도를 적용하며, 확인 없이는 아무것도 적용되지 않습니다.' },
      'power.danger.heading': { fr: 'Danger : vérifiez ce que vous allez modifier', it: 'Pericolo: controlla cosa stai per modificare', pt: 'Perigo: confira o que você vai alterar', zh: '危险：请确认您要更改的内容', ja: '危険：変更内容を確認してください', ko: '위험: 변경하려는 내용을 확인하세요' },
      'power.danger.moved': { fr: 'Vous avez déplacé {label} {from}→{to} {unit}', it: 'Hai spostato {label} {from}→{to} {unit}', pt: 'Você moveu {label} {from}→{to} {unit}', zh: '您已将 {label} 从 {from} 调整为 {to} {unit}', ja: '{label} を {from}→{to} {unit} に変更しました', ko: '{label}을(를) {from}→{to} {unit}(으)로 변경했습니다' },
      'power.danger.beyondSafe': { fr: 'Hors de la plage sûre : une confirmation supplémentaire sera demandée à l’application.', it: 'Fuori dall’intervallo sicuro: richiede una conferma aggiuntiva all’applicazione.', pt: 'Fora do intervalo seguro: requer confirmação adicional ao aplicar.', zh: '超出安全范围：应用时需要额外确认。', ja: '安全範囲外：適用時に追加の確認が必要です。', ko: '안전 범위를 벗어남: 적용 시 추가 확인이 필요합니다.' },
      'power.danger.railsNote': { fr: 'Chaque valeur est bornée à la plage sûre de votre appareil et le firmware impose ses propres limites. En cas de problème, redémarrez et utilisez la Réinitialisation usine.', it: 'Ogni valore viene limitato all’intervallo sicuro del tuo dispositivo e il firmware impone i propri limiti. Se qualcosa va storto, riavvia e usa il Ripristino di fabbrica.', pt: 'Cada valor é limitado ao intervalo seguro do dispositivo e o firmware impõe os seus próprios limites. Se algo der errado, reinicie e use o Reset de fábrica.', zh: '每个数值都会被限制在设备的安全范围内，固件也有自己的上限。若出现问题，请重启并使用恢复出厂设置。', ja: 'すべての値はデバイスの安全範囲内に制限され、ファームウェアにも独自の上限があります。問題が起きた場合は、再起動して「出荷時設定に戻す」を使用してください。', ko: '모든 값은 기기의 안전 범위로 제한되며 펌웨어도 자체 한도를 적용합니다. 문제가 생기면 재부팅한 후 공장 초기화를 사용하세요.' },
      'power.danger.pl1.up': { fr: 'PL1 trop élevé : le CPU reste chaud sous charge soutenue ; plus de chaleur et ventilateurs au maximum. Le firmware bridera (throttling) si la limite est trop dépassée.', it: 'PL1 troppo alto: la CPU resta calda sotto carico prolungato; più calore e ventole al massimo. Il firmware applicherà il throttling se si esagera.', pt: 'PL1 muito alto: a CPU permanece quente sob carga prolongada; mais calor e ventiladores no máximo. O firmware aplicará throttling se for excessivo.', zh: 'PL1 过高：CPU 在持续负载下会保持高温，发热更大，风扇满速运转。若超出过多，固件会触发降频。', ja: 'PL1 が高すぎます：持続的な負荷でCPUが高温のままとなり、発熱が増えてファンが最大回転になります。上げすぎるとファームウェアがスロットリングを行います。', ko: 'PL1이 너무 높음: 지속적인 부하에서 CPU가 계속 뜨겁고, 발열이 늘어나며 팬이 최대로 작동합니다. 너무 높으면 펌웨어가 스로틀링을 적용합니다.' },
      'power.danger.pl2.up': { fr: 'PL2 trop élevé : pics de température plus marqués pouvant déclencher du throttling et du bruit de ventilateurs.', it: 'PL2 troppo alto: picchi di temperatura più forti che possono causare throttling e rumore delle ventole.', pt: 'PL2 muito alto: picos de temperatura mais fortes que podem provocar throttling e ruído das ventiladores.', zh: 'PL2 过高：温度峰值更剧烈，可能触发降频并导致风扇噪音。', ja: 'PL2 が高すぎます：温度のピークが大きくなり、スロットリングやファン騒音の原因になることがあります。', ko: 'PL2가 너무 높음: 온도 급상승이 더 심해져 스로틀링과 팬 소음이 발생할 수 있습니다.' },
      'power.danger.dynamic_boost.up': { fr: 'Dynamic Boost trop élevé : le GPU consomme plus et chauffe davantage ; sur un châssis fin, le throttling peut survenir plus tôt.', it: 'Dynamic Boost troppo alto: la GPU consuma di più e si scalda di più; nei telai sottili può andare in throttling prima.', pt: 'Dynamic Boost muito alto: a GPU consome mais e aquece mais; em chassis finos pode entrar em throttling mais cedo.', zh: 'Dynamic Boost 过高：GPU 功耗和发热更大；在轻薄机身中可能更早触发降频。', ja: 'Dynamic Boost が高すぎます：GPUの消費電力と発熱が増え、薄型の筐体では早めにスロットリングが起きる場合があります。', ko: 'Dynamic Boost가 너무 높음: GPU의 전력 소모와 발열이 늘어나며, 얇은 섀시에서는 스로틀링이 더 일찍 발생할 수 있습니다.' },
      'power.danger.thermal_target.up': { fr: 'Plafond thermique trop élevé : le GPU fonctionnera plus chaud de façon soutenue ; usure thermique accrue à long terme.', it: 'Soglia termica troppo alta: la GPU funzionerà più calda in modo continuativo; maggiore usura termica a lungo termine.', pt: 'Limite térmico muito alto: a GPU funcionará mais quente de forma sustentada; maior desgaste térmico a longo prazo.', zh: '温度上限过高：GPU 将长期在更高温度下运行，长期热损耗更大。', ja: '温度上限が高すぎます：GPUが持続的により高温で動作し、長期的に熱による劣化が進みます。', ko: '온도 상한이 너무 높음: GPU가 지속적으로 더 뜨겁게 작동하며 장기적인 열 마모가 커집니다.' },
      'power.danger.base_clock_offset.up': { fr: 'Offset d’horloge de base trop élevé (overclock) : instabilité, artefacts à l’écran et plantages ; dans les cas extrêmes, cela peut endommager le GPU.', it: 'Offset del clock base troppo alto (overclock): instabilità, artefatti a schermo e crash; nei casi estremi può danneggiare la GPU.', pt: 'Offset do clock base muito alto (overclock): instabilidade, artefatos na tela e travamentos; em casos extremos pode danificar a GPU.', zh: '基础频率偏移过高（超频）：会导致不稳定、屏幕花屏和崩溃；极端情况下可能损坏 GPU。', ja: 'ベースクロックのオフセットが高すぎます（オーバークロック）：動作の不安定化、画面のアーティファクト、クラッシュが発生し、極端な場合はGPUが損傷するおそれがあります。', ko: '베이스 클럭 오프셋이 너무 높음(오버클럭): 불안정, 화면 아티팩트, 충돌이 발생하며 극단적인 경우 GPU가 손상될 수 있습니다.' },
      'power.danger.mem_clock_offset.up': { fr: 'Offset mémoire trop élevé : erreurs de texture (artefacts) et plantages de jeux si la VRAM ne suit pas.', it: 'Offset della memoria troppo alto: errori di texture (artefatti) e crash dei giochi se la VRAM non regge.', pt: 'Offset de memória muito alto: erros de textura (artefatos) e travamentos nos jogos se a VRAM não aguentar.', zh: '显存偏移过高：若 VRAM 无法承受，会出现纹理错误（花屏）并导致游戏崩溃。', ja: 'メモリのオフセットが高すぎます：VRAMが耐えられない場合、テクスチャの乱れ（アーティファクト）やゲームのクラッシュが発生します。', ko: '메모리 오프셋이 너무 높음: VRAM이 감당하지 못하면 텍스처 오류(아티팩트)와 게임 충돌이 발생합니다.' },
      'power.danger.pl1.down': { fr: 'PL1 trop bas : le CPU est nettement moins performant sous charge soutenue (compilation, rendu, jeux exigeants).', it: 'PL1 troppo basso: la CPU rende sensibilmente meno nei carichi prolungati (compilazione, rendering, giochi pesanti).', pt: 'PL1 muito baixo: a CPU tem um desempenho claramente inferior em cargas prolongadas (compilação, renderização, jogos pesados).', zh: 'PL1 过低：CPU 在持续负载（编译、渲染、大型游戏）下性能明显下降。', ja: 'PL1 が低すぎます：長時間の負荷（コンパイル、レンダリング、重いゲーム）でCPUの性能が大きく低下します。', ko: 'PL1이 너무 낮음: 장시간 부하(컴파일, 렌더링, 고사양 게임)에서 CPU 성능이 눈에 띄게 떨어집니다.' },
      'power.danger.pl2.down': { fr: 'PL2 trop bas (inférieur à PL1) : la rafale n’a plus d’effet ; les lancements et les pics paraissent lents.', it: 'PL2 troppo basso (sotto PL1): il burst non ha più effetto; le aperture e i picchi risultano lenti.', pt: 'PL2 muito baixo (abaixo de PL1): o burst deixa de ter efeito; aberturas e picos parecem lentos.', zh: 'PL2 过低（低于 PL1）：突发功率不再起作用，程序启动和负载峰值时会感觉卡顿。', ja: 'PL2 が低すぎます（PL1 未満）：バーストが効かなくなり、起動や負荷のピーク時に動作が遅く感じられます。', ko: 'PL2가 너무 낮음(PL1보다 낮음): 버스트가 효과를 잃어 실행이나 부하 급증 시 느리게 느껴집니다.' },
      'power.danger.dynamic_boost.down': { fr: 'Dynamic Boost trop bas : moins de FPS dans les jeux où le GPU pourrait emprunter des watts supplémentaires au CPU.', it: 'Dynamic Boost troppo basso: meno FPS nei giochi in cui la GPU potrebbe prendere watt extra dalla CPU.', pt: 'Dynamic Boost muito baixo: menos FPS em jogos onde a GPU poderia obter watts extra da CPU.', zh: 'Dynamic Boost 过低：在 GPU 本可向 CPU 借用额外瓦数的游戏中，帧率会下降。', ja: 'Dynamic Boost が低すぎます：GPUがCPUから追加のワット数を借りられるゲームでFPSが低下します。', ko: 'Dynamic Boost가 너무 낮음: GPU가 CPU의 여유 전력을 추가로 가져올 수 있는 게임에서 FPS가 떨어집니다.' },
      'power.danger.thermal_target.down': { fr: 'Plafond thermique trop bas : le GPU bridera plus tôt et vous perdrez en performance lors des pics.', it: 'Soglia termica troppo bassa: la GPU andrà in throttling prima e perderai prestazioni nei picchi.', pt: 'Limite térmico muito baixo: a GPU entrará em throttling mais cedo e perderá desempenho nos picos.', zh: '温度上限过低：GPU 会更早降频，负载峰值时性能会下降。', ja: '温度上限が低すぎます：GPUが早めにスロットリングし、負荷のピーク時に性能が低下します。', ko: '온도 상한이 너무 낮음: GPU가 더 일찍 스로틀링되어 부하 급증 시 성능이 떨어집니다.' },
      'power.danger.base_clock_offset.down': { fr: 'Offset d’horloge de base trop bas (undervolt agressif) : le système peut se figer, s’éteindre ou redémarrer. Récupérable en redémarrant.', it: 'Offset del clock base troppo basso (undervolt aggressivo): il sistema può bloccarsi, spegnersi o riavviarsi. Recuperabile riavviando.', pt: 'Offset do clock base muito baixo (undervolt agressivo): o sistema pode travar, desligar ou reiniciar. Recuperável reiniciando.', zh: '基础频率偏移过低（激进降压）：系统可能卡死、关机或重启。重启即可恢复。', ja: 'ベースクロックのオフセットが低すぎます（強いアンダーボルト）：システムがフリーズ、シャットダウン、または再起動する可能性があります。再起動で復旧できます。', ko: '베이스 클럭 오프셋이 너무 낮음(공격적인 언더볼트): 시스템이 멈추거나 꺼지거나 재부팅될 수 있습니다. 재부팅하면 복구됩니다.' },
      'power.danger.mem_clock_offset.down': { fr: 'Offset mémoire trop bas : perte de bande passante et performances réduites dans les jeux qui saturent la VRAM.', it: 'Offset della memoria troppo basso: perdita di larghezza di banda e prestazioni inferiori nei giochi che saturano la VRAM.', pt: 'Offset de memória muito baixo: perda de largura de banda e menor desempenho em jogos que saturam a VRAM.', zh: '显存偏移过低：带宽下降，在占满 VRAM 的游戏中性能降低。', ja: 'メモリのオフセットが低すぎます：帯域幅が失われ、VRAMを使い切るゲームで性能が低下します。', ko: '메모리 오프셋이 너무 낮음: 대역폭이 줄어 VRAM을 가득 채우는 게임에서 성능이 떨어집니다.' },
      'power.confirm.title': { fr: 'CENTRE DE PUISSANCE — Confirmer les modifications', it: 'CENTRO DI POTENZA — Conferma le modifiche', pt: 'CENTRO DE ENERGIA — Confirmar alterações', zh: '电源中心 — 确认更改', ja: 'パワーセンター — 変更の確認', ko: '전원 센터 — 변경 사항 확인' },
      'power.confirm.onlyChanged': { fr: 'Vous allez appliquer UNIQUEMENT ces modifications :', it: 'Stai per applicare SOLO queste modifiche:', pt: 'Você vai aplicar APENAS estas alterações:', zh: '您将仅应用以下更改：', ja: '次の変更のみを適用します：', ko: '다음 변경 사항만 적용됩니다:' },
      'power.confirm.rails': { fr: 'Les valeurs sont bornées aux plages sûres de votre appareil (double limitation) et le firmware impose ses propres limites. En cas de problème, redémarrez et utilisez la Réinitialisation usine ; ces modifications ne survivent pas à une coupure d’alimentation forcée.', it: 'I valori sono limitati agli intervalli sicuri del tuo dispositivo (doppio limite) e il firmware impone i propri limiti. Se qualcosa non funziona, riavvia e usa il Ripristino di fabbrica; queste modifiche non sopravvivono a uno spegnimento forzato.', pt: 'Os valores são limitados aos intervalos seguros do dispositivo (duplo limite) e o firmware impõe os seus próprios limites. Se algo falhar, reinicie e use o Reset de fábrica; estas alterações não sobrevivem a um desligamento forçado.', zh: '数值被限制在设备的安全范围内（双重限制），固件也有自己的上限。若出现问题，请重启并使用恢复出厂设置；这些更改在强制断电后不会保留。', ja: '値はデバイスの安全範囲内に制限され（二重の制限）、ファームウェアにも独自の上限があります。問題が起きた場合は、再起動して「出荷時設定に戻す」を使用してください。これらの変更は強制的な電源オフ後には保持されません。', ko: '값은 기기의 안전 범위로 제한되며(이중 제한) 펌웨어도 자체 한도를 적용합니다. 문제가 생기면 재부팅한 후 공장 초기화를 사용하세요. 이 변경 사항은 강제 전원 차단 후에는 유지되지 않습니다.' },
      'power.confirm.question': { fr: 'Appliquer ?', it: 'Applicare?', pt: 'Aplicar?', zh: '是否应用？', ja: '適用しますか？', ko: '적용하시겠습니까?' },
      'power.confirm.beyondTitle': { fr: 'CONFIRMATION SUPPLÉMENTAIRE — Hors de la plage sûre', it: 'CONFERMA AGGIUNTIVA — Fuori dall’intervallo sicuro', pt: 'CONFIRMAÇÃO ADICIONAL — Fora do intervalo seguro', zh: '额外确认 — 超出安全范围', ja: '追加の確認 — 安全範囲外', ko: '추가 확인 — 안전 범위 초과' },
      'power.confirm.beyondBody': { fr: 'Ces valeurs dépassent la plage sûre recommandée pour votre appareil. Le risque d’instabilité ou de dommages est PLUS ÉLEVÉ :', it: 'Questi valori superano l’intervallo sicuro consigliato per il tuo dispositivo. Il rischio di instabilità o danni è PIÙ ALTO:', pt: 'Estes valores excedem o intervalo seguro recomendado para o seu dispositivo. O risco de instabilidade ou danos é MAIOR:', zh: '这些数值超出了您设备推荐的安全范围。不稳定或损坏的风险更高：', ja: 'これらの値はお使いのデバイスで推奨される安全範囲を超えています。不安定化や損傷のリスクがより高くなります：', ko: '이 값들은 기기에 권장되는 안전 범위를 초과합니다. 불안정해지거나 손상될 위험이 더 높습니다:' },
      'power.confirm.beyondQuestion': { fr: 'Appliquer hors de la plage sûre ?', it: 'Applicare fuori dall’intervallo sicuro?', pt: 'Aplicar fora do intervalo seguro?', zh: '是否在安全范围之外应用？', ja: '安全範囲外で適用しますか？', ko: '안전 범위를 벗어나 적용하시겠습니까?' },
      'power.advanced.intro': { fr: 'Pas envie de vous compliquer la vie ? La plupart des gens activent simplement le Gardien (ci-dessous) et c’est tout. Le mode avancé sert au réglage manuel : choisissez une marque et un composant, cherchez votre modèle et ouvrez la documentation officielle d’undervolt/overclock. Ces limites varient selon le modèle ; consultez toujours la source officielle avant de sortir de la plage sûre.', it: 'Non vuoi complicarti la vita? La maggior parte delle persone attiva semplicemente il Guardiano (qui sotto) e basta. La modalità avanzata serve per la regolazione manuale: scegli marca e componente, cerca il tuo modello e apri la documentazione ufficiale su undervolt/overclock. Questi limiti variano in base al modello; consulta sempre la fonte ufficiale prima di uscire dall’intervallo sicuro.', pt: 'Não quer complicação? A maioria das pessoas apenas ativa o Guardião (abaixo) e pronto. O modo avançado é para quem quer ajustar manualmente: escolha a marca e o componente, procure o seu modelo e abra a documentação oficial de undervolt/overclock. Estes limites variam conforme o modelo; consulte sempre a fonte oficial antes de sair do intervalo seguro.', zh: '不想折腾？大多数人只需开启下方的守护即可。高级模式适用于手动调校：选择品牌和组件，搜索您的型号，并打开官方的降压/超频文档。这些限制因型号而异；在超出安全范围之前，请务必查阅官方资料。', ja: '面倒なことはしたくありませんか？ほとんどの方は、下のガーディアンを有効にするだけで十分です。詳細モードは手動で細かく調整したい方向けです。メーカーとコンポーネントを選び、モデルを検索して、公式のアンダーボルト／オーバークロック資料を開いてください。これらの制限はモデルによって異なります。安全範囲を超える前に、必ず公式の情報源を確認してください。', ko: '복잡한 건 싫으신가요? 대부분은 아래의 가디언만 켜면 끝입니다. 고급 모드는 직접 세밀하게 조정하려는 분을 위한 것입니다. 브랜드와 구성요소를 선택하고, 모델을 검색한 뒤 공식 언더볼트/오버클럭 문서를 여세요. 이 한도는 모델마다 다르므로, 안전 범위를 벗어나기 전에 반드시 공식 자료를 확인하세요.' },
      'power.advanced.unavailable': { fr: 'La base de documentation des appareils n’est pas encore disponible. Vous pouvez tout de même régler dans les plages sûres détectées pour votre machine.', it: 'Il database della documentazione dei dispositivi non è ancora disponibile. Puoi comunque regolare entro gli intervalli sicuri rilevati per il tuo computer.', pt: 'A base de documentação de dispositivos ainda não está disponível. Você ainda pode ajustar dentro dos intervalos seguros detectados para o seu equipamento.', zh: '设备文档数据库暂不可用。您仍可在为本机检测到的安全范围内进行调整。', ja: 'デバイスのドキュメントデータベースはまだ利用できません。お使いの本体で検出された安全範囲内であれば、引き続き調整できます。', ko: '기기 문서 데이터베이스를 아직 사용할 수 없습니다. 이 기기에서 감지된 안전 범위 내에서는 계속 조정할 수 있습니다.' },
      'power.advanced.safeRangeRules': { fr: 'Plages sûres', it: 'Intervalli sicuri', pt: 'Intervalos seguros', zh: '安全范围', ja: '安全範囲', ko: '안전 범위' },
      'power.advanced.officialDocs': { fr: 'Documentation officielle', it: 'Documentazione ufficiale', pt: 'Documentação oficial', zh: '官方文档', ja: '公式ドキュメント', ko: '공식 문서' },
      'power.advanced.source': { fr: 'Source', it: 'Fonte', pt: 'Fonte', zh: '来源', ja: '情報源', ko: '출처' },
      'power.advanced.needAck': { fr: 'Cochez « Je comprends les risques » dans le panneau Avancé pour appliquer.', it: 'Seleziona «Capisco i rischi» nel pannello Avanzate per applicare.', pt: 'Marque «Entendo os riscos» no painel Avançado para aplicar.', zh: '请在“高级”面板中勾选“我了解风险”后再应用。', ja: '適用するには、「詳細設定」パネルで「リスクを理解しました」にチェックを入れてください。', ko: '적용하려면 고급 패널에서 "위험을 이해합니다"를 선택하세요.' },
      'power.advanced.cc.cpuLaptop': { fr: 'CPU (portable)', it: 'CPU (portatile)', pt: 'CPU (portátil)', zh: 'CPU（笔记本）', ja: 'CPU（ノートPC）', ko: 'CPU (노트북)' },
      'power.advanced.cc.cpuDesktop': { fr: 'CPU (bureau)', it: 'CPU (desktop)', pt: 'CPU (desktop)', zh: 'CPU（台式机）', ja: 'CPU（デスクトップ）', ko: 'CPU (데스크톱)' },
      'power.advanced.cc.gpuLaptop': { fr: 'GPU (portable)', it: 'GPU (portatile)', pt: 'GPU (portátil)', zh: 'GPU（笔记本）', ja: 'GPU（ノートPC）', ko: 'GPU (노트북)' },
      'power.advanced.cc.gpuDesktop': { fr: 'GPU (bureau)', it: 'GPU (desktop)', pt: 'GPU (desktop)', zh: 'GPU（台式机）', ja: 'GPU（デスクトップ）', ko: 'GPU (데스크톱)' },
      'power.advanced.model': { fr: 'Modèle / SKU', it: 'Modello / SKU', pt: 'Modelo / SKU', zh: '型号 / SKU', ja: 'モデル / SKU', ko: '모델 / SKU' },
      'power.advanced.modelPlaceholder': { fr: 'Rechercher : RTX 4080, 14900HX, Legion...', it: 'Cerca: RTX 4080, 14900HX, Legion...', pt: 'Buscar: RTX 4080, 14900HX, Legion...', zh: '搜索：RTX 4080、14900HX、Legion...', ja: '検索：RTX 4080、14900HX、Legion...', ko: '검색: RTX 4080, 14900HX, Legion...' },
      'power.advanced.matches': { fr: 'Correspondances', it: 'Corrispondenze', pt: 'Correspondências', zh: '匹配结果', ja: '一致する項目', ko: '일치 항목' },
      'power.advanced.noMatches': { fr: 'Aucune correspondance. Utilisez la marque/le composant ou ajoutez une entrée officielle à device_docs.json.', it: 'Nessuna corrispondenza. Usa marca/componente oppure aggiungi una voce ufficiale a device_docs.json.', pt: 'Sem correspondências. Use a marca/componente ou adicione uma entrada oficial a device_docs.json.', zh: '没有匹配项。请使用品牌/组件，或向 device_docs.json 添加官方条目。', ja: '一致する項目がありません。メーカー／コンポーネントを指定するか、公式エントリを device_docs.json に追加してください。', ko: '일치하는 항목이 없습니다. 브랜드/구성요소를 사용하거나 공식 항목을 device_docs.json에 추가하세요.' },
      'power.advanced.showSupported': { fr: 'Afficher les modèles pris en charge', it: 'Mostra supportati', pt: 'Ver suportados', zh: '显示支持的型号', ja: '対応モデルを表示', ko: '지원 목록 보기' },
      'power.advanced.hideSupported': { fr: 'Masquer les modèles pris en charge', it: 'Nascondi supportati', pt: 'Ocultar suportados', zh: '隐藏支持的型号', ja: '対応モデルを非表示', ko: '지원 목록 숨기기' },
      'power.advanced.supportedSummary': { fr: '{count} entrées actuelles dans la base de documentation.', it: '{count} voci attuali nel database della documentazione.', pt: '{count} entradas atuais na base de documentação.', zh: '文档数据库中当前有 {count} 个条目。', ja: 'ドキュメントデータベースに現在 {count} 件のエントリがあります。', ko: '문서 데이터베이스에 현재 {count}개 항목이 있습니다.' },
      'power.advanced.models': { fr: 'Modèles / familles', it: 'Modelli / famiglie', pt: 'Modelos / famílias', zh: '型号 / 系列', ja: 'モデル / ファミリー', ko: '모델 / 제품군' },
      'power.advanced.allVendors': { fr: 'Toutes les marques', it: 'Tutte le marche', pt: 'Todas as marcas', zh: '所有品牌', ja: 'すべてのメーカー', ko: '모든 브랜드' },
      'power.reset.title': { fr: 'RÉINITIALISATION USINE', it: 'RIPRISTINO DI FABBRICA', pt: 'RESET DE FÁBRICA', zh: '恢复出厂设置', ja: '出荷時設定に戻す', ko: '공장 초기화' },
      'power.reset.body': { fr: 'Rétablit les limites de puissance aux valeurs d’origine de votre machine, détectées et enregistrées lors de la première ouverture de l’application.', it: 'Ripristina i limiti di potenza ai valori con cui è stato fornito il tuo computer, rilevati e salvati la prima volta che hai aperto l’app.', pt: 'Restaura os limites de potência para os valores com que seu equipamento veio de fábrica, detectados e salvos na primeira vez que você abriu o app.', zh: '将功率限制恢复为您的设备出厂时的数值，这些数值在您首次打开应用时已被检测并保存。', ja: '電力制限を、本体の出荷時の値に戻します。この値は、アプリを初めて開いたときに検出・保存されたものです。', ko: '전력 한도를 기기의 출고 시 값으로 복원합니다. 이 값은 앱을 처음 열 때 감지되어 저장된 것입니다.' },
      'power.reset.question': { fr: 'Continuer ?', it: 'Continuare?', pt: 'Continuar?', zh: '是否继续？', ja: '続行しますか？', ko: '계속하시겠습니까?' },
      'power.reset': { fr: 'RÉINIT. USINE', it: 'RIPRISTINO DI FABBRICA', pt: 'RESET DE FÁBRICA', zh: '恢复出厂设置', ja: '出荷時設定に戻す', ko: '공장 초기화' },
      'power.resetting': { fr: 'RÉINITIALISATION…', it: 'RIPRISTINO IN CORSO…', pt: 'RESETANDO…', zh: '正在恢复…', ja: 'リセット中…', ko: '초기화 중…' },
      'power.apply': { fr: 'APPLIQUER', it: 'APPLICA', pt: 'APLICAR', zh: '应用', ja: '適用', ko: '적용' },
      'power.applying': { fr: 'APPLICATION…', it: 'APPLICAZIONE…', pt: 'APLICANDO…', zh: '正在应用…', ja: '適用中…', ko: '적용 중…' },
      'power.notAvailableConfig': { fr: 'Non disponible dans cette configuration', it: 'Non disponibile in questa configurazione', pt: 'Não disponível nesta configuração', zh: '当前配置下不可用', ja: 'この構成では利用できません', ko: '이 구성에서는 사용할 수 없습니다' },
    };
    try { window.i18n.register(D6); } catch (_) { /* nunca bloquea la UI */ }
  })();

  /* ---- estado del módulo ---- */
  let powerState = null;       // última respuesta de getPowerControl()
  let pendingChanges = {};     // { pl1: 120, pl2: 160, … }
  let activeTab = 'guardian';  // 'guardian' | 'cpu' | 'gpu'
  let advancedConsent = {};    // { base_clock_offset: true, … } — consentimiento avanzado por clave
  let thermalState = null;     // última respuesta de getThermalGuardian()
  let deviceDocs = null;       // device_docs.json cargado (lazy)
  let advancedAck = false;     // check "Entiendo los riesgos" del panel Avanzado
  let latestStats = null;      // última muestra live para costo estimado/guardián

  /* ================================================================
     SUSCRIPTOR LIVE: se registra UNA sola vez y actualiza las cabeceras
     con los valores actuales sin reconstruir los sliders.
  ================================================================= */
  window.rog.onStats((stats) => {
    latestStats = stats;
    if (!stats.power_control) return;
    renderPowerLive(stats.power_control);
  });

  /* ================================================================
     renderPowerLive — actualiza solo los valores "actuales" mientras
     el modal está abierto. No reconstruye los sliders (lo hace
     openPowerModal).
  ================================================================= */
  function renderPowerLive(pc) {
    if (!pc || !pc.controls) return;
    // Si el modal está oculto no hay nada que actualizar en la UI live.
    const modal = $('power-modal');
    if (!modal || modal.classList.contains('hidden')) return;

    const controls = pc.controls;
    for (const [key, ctrl] of Object.entries(controls)) {
      const liveEl = document.querySelector(`[data-power-live="${key}"]`);
      if (!liveEl) continue;
      if (ctrl.value !== undefined && ctrl.value !== null) {
        liveEl.textContent = t('power.current_value', { v: ctrl.value, u: ctrl.unit || '' });
      }
    }
  }

  /* ================================================================
     buildSliders — construye los controles de un tab dado la respuesta
     de getPowerControl(). Devuelve un <div> listo para insertar.
  ================================================================= */
  const CLOCK_OFFSET_KEYS = ['base_clock_offset', 'mem_clock_offset'];

  function controlLabel(ctrl, key) {
    const lang = currentLang();
    return ctrl[`label_${lang}`] || ctrl.label_en || ctrl.label_es || ctrl.label || key;
  }

  function buildSliders(controls, tabKeys) {
    const wrap = document.createElement('div');

    tabKeys.forEach((key, idx) => {
      const ctrl = controls[key];
      if (!ctrl) return;

      const isOffset = CLOCK_OFFSET_KEYS.includes(key);
      const isLocked = !ctrl.writable;
      const block = document.createElement('div');
      block.className = 'power-control' + (isLocked ? ' locked' : '') + (isOffset ? ' power-offset' : '');
      block.dataset.key = key;

      // cabecera
      const header = document.createElement('div');
      header.className = 'power-control-header';

      const labelSpan = document.createElement('span');
      labelSpan.className = 'power-control-label';
      labelSpan.textContent = controlLabel(ctrl, key);

      const unitSpan = document.createElement('span');
      unitSpan.className = 'power-control-unit';
      unitSpan.textContent = ctrl.unit || '';

      const defaultSpan = document.createElement('span');
      defaultSpan.className = 'power-control-default';
      defaultSpan.textContent = isOffset
        ? t('power.factoryZero')
        : t('power.factory_value', { v: ctrl.default, u: ctrl.unit || '' });

      header.appendChild(labelSpan);
      header.appendChild(unitSpan);
      header.appendChild(defaultSpan);
      block.appendChild(header);

      // live actual value badge
      const liveNote = document.createElement('span');
      liveNote.className = 'power-live-note';
      liveNote.dataset.powerLive = key;
      liveNote.textContent = ctrl.value !== undefined ? t('power.current_value', { v: ctrl.value, u: ctrl.unit || '' }) : '';
      block.appendChild(liveNote);

      // tooltip (descripción Armoury Crate traducida)
      const tooltip = document.createElement('span');
      tooltip.className = 'power-control-tooltip';
      tooltip.textContent = powerTooltip(key);
      block.appendChild(tooltip);

      if (isLocked) {
        // modo bloqueado: solo mostrar el valor y el motivo, sin slider
        const reasonEl = document.createElement('span');
        reasonEl.className = 'power-control-reason';
        reasonEl.textContent = window.RogCapabilityReasons.reasonText(ctrl, isOffset
          ? t('power.nvmlUnavailable')
          : tf('power.notAvailableConfig', 'No disponible en esta configuración'));
        block.appendChild(reasonEl);

        // slider y numbox deshabilitados para consistencia visual
        const rowEl = document.createElement('div');
        rowEl.className = 'power-control-row';

        const sliderWrap = document.createElement('div');
        sliderWrap.className = 'power-slider-wrap';

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'power-slider';
        slider.min = ctrl.min;
        slider.max = ctrl.max;
        slider.value = ctrl.value !== undefined ? ctrl.value : ctrl.default;
        slider.disabled = true;
        sliderWrap.appendChild(slider);
        rowEl.appendChild(sliderWrap);

        const numbox = document.createElement('input');
        numbox.type = 'number';
        numbox.className = 'power-numbox';
        numbox.min = ctrl.min;
        numbox.max = ctrl.max;
        numbox.value = ctrl.value !== undefined ? ctrl.value : ctrl.default;
        numbox.disabled = true;
        rowEl.appendChild(numbox);

        block.appendChild(rowEl);
      } else if (isOffset) {
        // ---- offsets de reloj GPU: slider con rango SEGURO + opción avanzada ----
        buildOffsetControl(block, key, ctrl);
      } else {
        // modo editable: slider + numbox enlazados
        const rowEl = document.createElement('div');
        rowEl.className = 'power-control-row';

        const sliderWrap = document.createElement('div');
        sliderWrap.className = 'power-slider-wrap';

        const slider = document.createElement('input');
        slider.type = 'range';
        slider.className = 'power-slider';
        slider.min = ctrl.min;
        slider.max = ctrl.max;
        slider.step = 1;
        slider.value = ctrl.value !== undefined ? ctrl.value : ctrl.default;
        slider.dataset.key = key;

        // tick de fábrica
        const tickPct = ((ctrl.default - ctrl.min) / (ctrl.max - ctrl.min)) * 100;
        const tick = document.createElement('span');
        tick.className = 'power-default-tick';
        tick.style.left = `${tickPct}%`;
        tick.title = t('power.factory_value', { v: ctrl.default, u: ctrl.unit || '' });
        tick.textContent = `▲${ctrl.default}`;
        sliderWrap.appendChild(slider);
        sliderWrap.appendChild(tick);
        rowEl.appendChild(sliderWrap);

        const numbox = document.createElement('input');
        numbox.type = 'number';
        numbox.className = 'power-numbox';
        numbox.min = ctrl.min;
        numbox.max = ctrl.max;
        numbox.step = 1;
        numbox.value = slider.value;
        numbox.dataset.key = key;
        rowEl.appendChild(numbox);

        block.appendChild(rowEl);

        // enlace bidireccional slider ↔ numbox
        slider.addEventListener('input', () => {
          numbox.value = slider.value;
          recordChange(key, Number(slider.value));
          checkPlConstraint();
        });
        numbox.addEventListener('input', () => {
          const clamped = Math.max(ctrl.min, Math.min(ctrl.max, Number(numbox.value) || ctrl.default));
          slider.value = clamped;
          recordChange(key, clamped);
          checkPlConstraint();
        });
        numbox.addEventListener('change', () => {
          const clamped = Math.max(ctrl.min, Math.min(ctrl.max, Number(numbox.value) || ctrl.default));
          numbox.value = clamped;
          slider.value = clamped;
          recordChange(key, clamped);
          checkPlConstraint();
        });
      }

      // separador entre grupos (entre CPU y GPU en sus respectivos tabs)
      if (idx > 0) {
        const hr = document.createElement('hr');
        hr.className = 'power-divider';
        wrap.appendChild(hr);
      }

      wrap.appendChild(block);
    });

    return wrap;
  }

  /* ================================================================
     buildOffsetControl — slider de offset de reloj GPU (núcleo/memoria).
     Rango SEGURO por defecto (device_profiles.json min/max); un checkbox
     "modo avanzado" desbloquea el rango absoluto del driver (abs_min/abs_max,
     vía NVML) con una advertencia adicional. Fábrica = 0 MHz siempre.
  ================================================================= */
  function buildOffsetControl(block, key, ctrl) {
    const safeMin = ctrl.min;
    const safeMax = ctrl.max;
    const absMin = ctrl.abs_min !== undefined && ctrl.abs_min !== null ? ctrl.abs_min : safeMin;
    const absMax = ctrl.abs_max !== undefined && ctrl.abs_max !== null ? ctrl.abs_max : safeMax;
    const hasAdvanced = absMin < safeMin || absMax > safeMax;

    let useAdvanced = !!advancedConsent[key];
    const effMin = () => (useAdvanced ? absMin : safeMin);
    const effMax = () => (useAdvanced ? absMax : safeMax);

    const rowEl = document.createElement('div');
    rowEl.className = 'power-control-row';

    const sliderWrap = document.createElement('div');
    sliderWrap.className = 'power-slider-wrap';

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'power-slider power-slider-offset';
    slider.min = effMin();
    slider.max = effMax();
    slider.step = 1;
    slider.value = ctrl.value !== undefined ? ctrl.value : 0;
    slider.dataset.key = key;

    // tick de fábrica SIEMPRE en 0 MHz
    const tick = document.createElement('span');
    tick.className = 'power-default-tick power-zero-tick';
    const zeroPct = ((0 - effMin()) / (effMax() - effMin())) * 100;
    tick.style.left = `${Math.max(0, Math.min(100, zeroPct))}%`;
    tick.title = t('power.factoryZero');
    tick.textContent = '▲0';
    sliderWrap.appendChild(slider);
    sliderWrap.appendChild(tick);
    rowEl.appendChild(sliderWrap);

    const numbox = document.createElement('input');
    numbox.type = 'number';
    numbox.className = 'power-numbox';
    numbox.min = effMin();
    numbox.max = effMax();
    numbox.step = 1;
    numbox.value = slider.value;
    numbox.dataset.key = key;
    rowEl.appendChild(numbox);

    block.appendChild(rowEl);

    // rango visible (seguro/avanzado) bajo el slider
    const rangeNote = document.createElement('span');
    rangeNote.className = 'power-range-note';
    function renderRangeNote() {
      rangeNote.textContent = useAdvanced
        ? `${t('power.advancedRange')}: ${absMin}..${absMax} MHz`
        : `${t('power.safeRange')}: ${safeMin}..${safeMax} MHz`;
      rangeNote.classList.toggle('advanced', useAdvanced);
    }
    renderRangeNote();
    block.appendChild(rangeNote);

    function applyClamp(val) {
      const clamped = Math.max(effMin(), Math.min(effMax(), val));
      slider.value = clamped;
      numbox.value = clamped;
      recordChange(key, clamped);
    }

    slider.addEventListener('input', () => applyClamp(Number(slider.value)));
    numbox.addEventListener('input', () => applyClamp(Number(numbox.value) || 0));
    numbox.addEventListener('change', () => applyClamp(Number(numbox.value) || 0));

    // checkbox "modo avanzado" — solo si el rango absoluto excede el seguro
    if (hasAdvanced) {
      const advWrap = document.createElement('label');
      advWrap.className = 'power-advanced-toggle';

      const advCheck = document.createElement('input');
      advCheck.type = 'checkbox';
      advCheck.checked = useAdvanced;

      const advText = document.createElement('span');
      advText.textContent = ` ${t('power.advancedRange')}`;

      advWrap.appendChild(advCheck);
      advWrap.appendChild(advText);
      block.appendChild(advWrap);

      advCheck.addEventListener('change', async () => {
        if (advCheck.checked) {
          // DOBLE CONSENTIMIENTO para exceder el rango seguro hacia el absoluto.
          const ok = await window.rogConfirm(
            `${t('power.consentTitle')}\n\n${t('power.consentAdvanced')}\n\n` +
            `${t('power.consentOverclock')}\n\n${t('power.consentUndervolt')}\n\n` +
            `${t('power.consentRecover')}`,
            { title: t('power.consentTitle') }
          );
          if (!ok) {
            advCheck.checked = false;
            return;
          }
          advancedConsent[key] = true;
          useAdvanced = true;
        } else {
          advancedConsent[key] = false;
          useAdvanced = false;
        }
        // reclamp valor actual al nuevo rango efectivo y refrescar UI
        slider.min = effMin();
        slider.max = effMax();
        numbox.min = effMin();
        numbox.max = effMax();
        applyClamp(Number(slider.value));
        renderRangeNote();
        const zPct = ((0 - effMin()) / (effMax() - effMin())) * 100;
        tick.style.left = `${Math.max(0, Math.min(100, zPct))}%`;
        renderDangerStrip();
      });
    }
  }

  /* ================================================================
     powerTooltip — explicación corta de cada control (i18n, 8 idiomas).
  ================================================================= */
  const EXPLAIN_KEYS = {
    pl1: 'pl1', pl2: 'pl2', dynamic_boost: 'dynamic_boost',
    thermal_target: 'thermal_target',
    base_clock_offset: 'base_clock_offset', mem_clock_offset: 'mem_clock_offset',
  };

  function powerTooltip(key) {
    const ek = EXPLAIN_KEYS[key];
    return ek ? t(`power.explain.${ek}.body`) : '';
  }

  /* ================================================================
     DANGER: consecuencia concreta por control (subir mucho / bajar mucho).
     Texto corto y honesto, distinto del tooltip largo. Vía tf() para que
     funcione aunque la clave aún no esté cableada en i18n.js.
  ================================================================= */
  const DANGER_UP = {
    pl1: ['power.danger.pl1.up', 'PL1 muy alto: la CPU se mantiene caliente bajo carga larga; más calor y ventiladores al máximo. El firmware hará throttling si se pasa.'],
    pl2: ['power.danger.pl2.up', 'PL2 muy alto: picos de temperatura más fuertes que pueden disparar throttling y ruido de ventiladores.'],
    dynamic_boost: ['power.danger.dynamic_boost.up', 'Dynamic Boost muy alto: la GPU consume más y se calienta más; en chasis delgados puede activar throttling antes.'],
    thermal_target: ['power.danger.thermal_target.up', 'Techo térmico muy alto: la GPU correrá más caliente de forma sostenida; mayor desgaste térmico a largo plazo.'],
    base_clock_offset: ['power.danger.base_clock_offset.up', 'Offset de reloj base muy alto (overclock): inestabilidad, artefactos en pantalla y cuelgues; en casos extremos puede dañar la GPU.'],
    mem_clock_offset: ['power.danger.mem_clock_offset.up', 'Offset de memoria muy alto: errores de textura (artefactos) y cierres de juego si la VRAM no aguanta.'],
  };
  const DANGER_DOWN = {
    pl1: ['power.danger.pl1.down', 'PL1 muy bajo: la CPU rinde notablemente menos en cargas largas (compilar, render, juegos pesados).'],
    pl2: ['power.danger.pl2.down', 'PL2 muy bajo (por debajo de PL1): la ráfaga deja de tener efecto; aperturas y picos se sienten lentos.'],
    dynamic_boost: ['power.danger.dynamic_boost.down', 'Dynamic Boost muy bajo: menos FPS en juegos donde la GPU podría tomar vatios extra de la CPU.'],
    thermal_target: ['power.danger.thermal_target.down', 'Techo térmico muy bajo: la GPU hará throttling antes y perderás rendimiento en picos.'],
    base_clock_offset: ['power.danger.base_clock_offset.down', 'Offset de reloj base muy bajo (undervolt agresivo): el sistema puede congelarse, apagarse o reiniciarse. Recuperable reiniciando.'],
    mem_clock_offset: ['power.danger.mem_clock_offset.down', 'Offset de memoria muy bajo: pérdida de ancho de banda y menos rendimiento en juegos que saturan la VRAM.'],
  };

  /* ================================================================
     recordChange — acumula los cambios del usuario en pendingChanges.
  ================================================================= */
  function recordChange(key, value) {
    if (!powerState || !powerState.controls) return;
    const ctrl = powerState.controls[key];
    if (!ctrl) return;
    // si vuelve al valor actual del hardware, lo quitamos de pendientes
    if (value === ctrl.value) {
      delete pendingChanges[key];
    } else {
      pendingChanges[key] = value;
    }
    refreshApplyState();
    renderDangerStrip();
  }

  /* refreshApplyState — habilita/inhabilita APLICAR según haya cambios y,
     si el panel Avanzado está abierto, según el check "Entiendo los riesgos". */
  function refreshApplyState() {
    const applyBtn = $('power-apply');
    if (!applyBtn) return;
    const hasChanges = Object.keys(pendingChanges).length > 0;
    const advOpen = !isAdvancedPanelHidden();
    applyBtn.disabled = !hasChanges || (advOpen && !advancedAck);
  }

  function isAdvancedPanelHidden() {
    const panel = $('power-advanced-panel');
    return !panel || panel.classList.contains('hidden');
  }

  /* ================================================================
     checkPlConstraint — advierte si PL2 < PL1.
  ================================================================= */
  function checkPlConstraint() {
    const warn = $('power-pl-warn');
    if (!warn) return;
    const pl1 = currentValue('pl1');
    const pl2 = currentValue('pl2');
    if (pl1 !== null && pl2 !== null && pl2 < pl1) {
      warn.classList.add('visible');
    } else {
      warn.classList.remove('visible');
    }
  }

  function currentValue(key) {
    if (pendingChanges[key] !== undefined) return pendingChanges[key];
    if (powerState && powerState.controls && powerState.controls[key]) {
      return powerState.controls[key].value;
    }
    return null;
  }

  /* ================================================================
     buildChangeList — DETECCIÓN POR-CAMBIO: compara pendingChanges contra el
     valor leído del hardware y devuelve SOLO lo que se movió, con dirección.
     Cada item: {key, label, unit, from, to, dir:'up'|'down', beyondSafe}.
  ================================================================= */
  function buildChangeList() {
    const out = [];
    if (!powerState || !powerState.controls) return out;
    for (const [key, to] of Object.entries(pendingChanges)) {
      const ctrl = powerState.controls[key];
      if (!ctrl) continue;
      const from = ctrl.value !== undefined && ctrl.value !== null ? ctrl.value : ctrl.default;
      if (to === from) continue;
      const dir = to > from ? 'up' : 'down';
      const safeMin = ctrl.min;
      const safeMax = ctrl.max;
      const beyondSafe =
        (safeMin !== undefined && safeMin !== null && to < safeMin) ||
        (safeMax !== undefined && safeMax !== null && to > safeMax);
      out.push({
        key,
        label: controlLabel(ctrl, key),
        unit: ctrl.unit || '',
        from,
        to,
        dir,
        beyondSafe,
      });
    }
    return out;
  }

  /* ================================================================
     renderDangerStrip — pinta la franja de PELIGRO (inline, antes de los
     botones) que lista SOLO los controles cambiados y, por cada uno, la
     consecuencia concreta de moverlo en esa dirección. Si algún cambio
     excede el rango seguro, lo marca y exige doble consentimiento al aplicar.
  ================================================================= */
  function renderDangerStrip() {
    const strip = $('power-danger-strip');
    if (!strip) return;
    const changes = buildChangeList();

    if (changes.length === 0) {
      strip.classList.add('hidden');
      strip.innerHTML = '';
      return;
    }

    strip.classList.remove('hidden');
    strip.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'power-danger-head';
    head.textContent = tf('power.danger.heading', 'Peligro: revisa qué vas a mover');
    strip.appendChild(head);

    const list = document.createElement('ul');
    list.className = 'power-danger-list';

    changes.forEach((c) => {
      const li = document.createElement('li');
      li.className = 'power-danger-item' + (c.beyondSafe ? ' beyond-safe' : '');

      const move = document.createElement('div');
      move.className = 'power-danger-move';
      // "Moviste GPU Dynamic Boost 25→18 W"
      move.textContent = tf('power.danger.moved', 'Moviste {label} {from}→{to} {unit}', {
        label: c.label, from: c.from, to: c.to, unit: c.unit,
      });
      li.appendChild(move);

      const tbl = c.dir === 'up' ? DANGER_UP : DANGER_DOWN;
      const entry = tbl[c.key];
      if (entry) {
        const cons = document.createElement('div');
        cons.className = 'power-danger-consequence';
        cons.textContent = tf(entry[0], entry[1]);
        li.appendChild(cons);
      }

      if (c.beyondSafe) {
        const flag = document.createElement('div');
        flag.className = 'power-danger-beyond';
        flag.textContent = tf('power.danger.beyondSafe',
          'Fuera del rango seguro: requiere confirmación adicional al aplicar.');
        li.appendChild(flag);
      }

      list.appendChild(li);
    });

    strip.appendChild(list);

    // rieles de seguridad (tranquilizador pero honesto)
    const rails = document.createElement('div');
    rails.className = 'power-danger-rails';
    rails.textContent = tf('power.danger.railsNote',
      'Cada valor se recorta al rango seguro de tu dispositivo y el firmware impone sus propios topes. Si algo falla, reinicia y usa Reset a fábrica.');
    strip.appendChild(rails);
  }

  /* Sentence case for the strings stored in capitals, and the messages of failed reads. */
  if (window.i18n && typeof window.i18n.register === 'function') {
    const rows = {
      'modal.power': ['Centro de poder', 'Power center', 'Centre d’alimentation', 'Centro alimentazione', 'Centro de energia'],
      'power.tab_guardian': ['Guardián', 'Guardian', 'Gardien', 'Guardiano', 'Guardião'],
      'power.guardian.title': ['Guardián CPU/GPU', 'CPU/GPU guardian', 'Gardien CPU/GPU', 'Guardiano CPU/GPU', 'Guardião CPU/GPU'],
      'power.reset.title': ['Reset a fábrica', 'Factory reset', 'Réinitialisation usine', 'Ripristino di fabbrica', 'Reset de fábrica'],
      'power.reset': ['Reset a fábrica', 'Factory reset', 'Réinit. usine', 'Ripristino di fabbrica', 'Reset de fábrica'],
      'power.resetting': ['Reseteando…', 'Resetting…', 'Réinitialisation…', 'Ripristino in corso…', 'Resetando…'],
      'power.apply': ['Aplicar', 'Apply', 'Appliquer', 'Applica', 'Aplicar'],
      'power.applying': ['Aplicando…', 'Applying…', 'Application…', 'Applicazione…', 'Aplicando…'],
      'power.thermalDisable': ['Desactivar guardián', 'Disable guardian', 'Désactiver le gardien', 'Disattiva guardiano', 'Desativar guardião'],
      'power.thermalEnable': ['Activar guardián', 'Enable guardian', 'Activer le gardien', 'Attiva guardiano', 'Ativar guardião'],
      'power.confirm.title': ['Confirmar cambios', 'Confirm changes', 'Confirmer les modifications', 'Conferma le modifiche', 'Confirmar alterações'],
      'power.consentTitle': ['Ajuste de relojes de la GPU', 'GPU clock offsets', 'Décalages d’horloge GPU', 'Offset di clock GPU', 'Offsets de clock da GPU'],
    };
    const dict = {};
    for (const [key, [es, en, fr, it, pt]] of Object.entries(rows)) dict[key] = { es, en, fr, it, pt };
    window.i18n.register(dict);
    window.i18n.register({
      'power.confirm.continueBtn': { es: 'Continuar y aplicar', en: 'Continue and apply', fr: 'Continuer et appliquer', it: 'Continua e applica', pt: 'Continuar e aplicar', zh: '继续并应用', ja: '続行して適用', ko: '계속하여 적용' },
      'power.confirm.pkexec': { es: 'Se pedirá tu contraseña de administrador para cambiar los límites. La app no la guarda.', en: 'Your administrator password will be asked to change the limits. The app does not store it.', fr: 'Votre mot de passe administrateur sera demandé pour modifier les limites. L’application ne le conserve pas.', it: 'Verrà chiesta la password di amministratore per cambiare i limiti. L’app non la memorizza.', pt: 'Será pedida a sua senha de administrador para alterar os limites. O app não a guarda.', zh: '更改限制时需要管理员密码。应用不会保存密码。', ja: '制限を変更するには管理者パスワードが必要です。アプリは保存しません。', ko: '한도를 변경하려면 관리자 비밀번호가 필요합니다. 앱은 저장하지 않습니다.' },
      'power.apply_failed': { es: 'Los límites no se aplicaron y siguen como estaban. Vuelve a intentarlo.', en: 'The limits were not applied and stay as they were. Try again.', fr: 'Les limites n’ont pas été appliquées et restent inchangées. Réessayez.', it: 'I limiti non sono stati applicati e restano come prima. Riprova.', pt: 'Os limites não foram aplicados e continuam como estavam. Tente novamente.', zh: '限制未应用，保持原样。请重试。', ja: '制限は適用されず、元のままです。もう一度お試しください。', ko: '한도가 적용되지 않았고 이전 그대로입니다. 다시 시도하세요.' },
      'power.reset_failed': { es: 'No se restauraron los valores de fábrica. Vuelve a intentarlo.', en: 'The factory values were not restored. Try again.', fr: 'Les valeurs d’usine n’ont pas été rétablies. Réessayez.', it: 'I valori di fabbrica non sono stati ripristinati. Riprova.', pt: 'Os valores de fábrica não foram restaurados. Tente novamente.', zh: '未恢复出厂值。请重试。', ja: '出荷時の値に戻せませんでした。もう一度お試しください。', ko: '출고 값을 복원하지 못했습니다. 다시 시도하세요.' },
      'power.guardian.failed': { es: 'El guardián no cambió. Vuelve a intentarlo.', en: 'The guardian was not changed. Try again.', fr: 'Le gardien n’a pas été modifié. Réessayez.', it: 'Il guardiano non è cambiato. Riprova.', pt: 'O guardião não foi alterado. Tente novamente.', zh: '守护状态未改变。请重试。', ja: 'ガーディアンは変更されていません。もう一度お試しください。', ko: '가디언이 변경되지 않았습니다. 다시 시도하세요.' },
      'power.unread_limits': { es: 'No se pudieron leer los límites de potencia.', en: 'The power limits could not be read.', fr: 'Impossible de lire les limites de puissance.', it: 'Impossibile leggere i limiti di potenza.', pt: 'Não foi possível ler os limites de potência.', zh: '无法读取功耗限制。', ja: '電力制限を読み込めませんでした。', ko: '전력 제한을 읽을 수 없습니다.' },
      'power.unread_docs': { es: 'No se pudo leer la documentación de los dispositivos.', en: 'The device documentation could not be read.', fr: 'Impossible de lire la documentation des appareils.', it: 'Impossibile leggere la documentazione dei dispositivi.', pt: 'Não foi possível ler a documentação dos dispositivos.', zh: '无法读取设备文档。', ja: 'デバイスの資料を読み込めませんでした。', ko: '장치 문서를 읽을 수 없습니다.' },
      'power.no_matches': { es: 'Sin coincidencias. Prueba otra marca o componente.', en: 'No matches. Try another brand or component.', fr: 'Aucun résultat. Essayez une autre marque ou un autre composant.', it: 'Nessun risultato. Prova un’altra marca o componente.', pt: 'Sem resultados. Experimente outra marca ou componente.', zh: '没有匹配项。请尝试其他品牌或组件。', ja: '一致する項目がありません。別のブランドか部品を選んでください。', ko: '일치하는 항목이 없습니다. 다른 브랜드나 부품을 선택하세요.' },
    });
  }

  // The answer, or null when the read fails, says no, or has not answered after 10 s.
  function read(call) {
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve(null), 10000);
      const done = (res) => { clearTimeout(late); resolve(res && res.ok !== false ? res : null); };
      new Promise((ok) => ok(call())).then(done, () => done(null));
    });
  }

  function retryButton(again) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'v25-btn power-retry';
    b.textContent = t('config.retry');
    b.addEventListener('click', () => {
      // the button goes away with the next paint: keep the focus inside the dialog
      const cancel = $('power-cancel');
      if (cancel && cancel.focus) cancel.focus();
      again();
    });
    return b;
  }

  /* The one status line of the dialog: waiting, failed (with "Try again") or unsupported. */
  function showPowerStatus(msg, again) {
    const box = $('power-unavail');
    if (!box) return;
    box.textContent = msg || '';
    if (again) box.appendChild(retryButton(again));
    box.style.display = msg ? 'block' : 'none';
  }

  /* ================================================================
     openPowerModal — llama a getPowerControl(), construye los sliders
     y abre el modal.
  ================================================================= */
  let generation = 0;       // a later open or retry makes the earlier answers stale
  let returnFocus = null;

  async function openPowerModal() {
    const modal = $('power-modal');
    const request = ++generation;
    pendingChanges = {};
    powerState = null;
    if (modal.classList.contains('hidden')) returnFocus = document.activeElement;
    modal.classList.remove('hidden');

    // cerrar panel avanzado al (re)abrir
    closeAdvancedPanel();
    renderDangerStrip();

    // mostrar estado de carga
    const cpuPanel = $('power-cpu-panel');
    const gpuPanel = $('power-gpu-panel');
    const guardianPanel = $('power-guardian-panel');
    for (const panel of [cpuPanel, gpuPanel, guardianPanel]) {
      if (panel) { panel.innerHTML = ''; panel.replaceChildren(); }
    }
    refreshApplyState();
    showPowerStatus(t('power.loading'));

    const result = await read(() => window.rog.getPowerControl());
    if (request !== generation) return;
    if (!result) {
      showPowerStatus(t('power.unread_limits'), openPowerModal);
      return;
    }
    showPowerStatus('');

    powerState = result;

    if (!result.available) {
      showPowerStatus(t('power.err_unavailable'));
      // An AMD GPU is controlled through amdgpu sysfs, not the ASUS/NVIDIA
      // path above: still offer it, on the GPU tab.
      renderAmdGpu(gpuPanel).then((n) => { if (n) switchTab('gpu'); });
      return;
    }

    const controls = result.controls || {};

    // reconstruir tab CPU
    if (cpuPanel) {
      cpuPanel.innerHTML = '';
      const cpuContent = buildSliders(controls, ['pl1', 'pl2']);
      cpuPanel.appendChild(cpuContent);
    }

    // reconstruir tab GPU
    if (gpuPanel) {
      gpuPanel.innerHTML = '';
      const gpuContent = buildSliders(controls,
        ['dynamic_boost', 'thermal_target', 'base_clock_offset', 'mem_clock_offset']);
      gpuPanel.appendChild(gpuContent);
      renderAmdGpu(gpuPanel);
    }

    // reconstruir tab GUARDIÁN
    if (guardianPanel) {
      guardianPanel.innerHTML = '';
      const guardianSection = document.createElement('div');
      guardianSection.id = 'power-thermal-guardian';
      guardianSection.className = 'power-thermal-guardian';
      guardianPanel.appendChild(guardianSection);
      renderThermalGuardian();
    }

    // resetear advertencia PL y botón aplicar
    checkPlConstraint();
    refreshApplyState();

    // activar la pestaña que estaba activa
    switchTab(activeTab);
  }

  /* ================================================================
     renderThermalGuardian — pinta la sección del guardián CPU/GPU.
  ================================================================= */
  let guardianRequest = 0;

  async function renderThermalGuardian() {
    const section = $('power-thermal-guardian');
    if (!section) return;
    const request = ++guardianRequest;
    const note = (msg, again) => {
      section.innerHTML = '';
      section.replaceChildren();
      const p = document.createElement('p');
      p.className = 'power-status-note';
      p.textContent = msg;
      section.appendChild(p);
      if (again) section.appendChild(retryButton(again));
    };
    if (!section.children.length) note(t('power.thermalLoading'));

    // both reads come before painting, so a slow one cannot leave the section half drawn
    const [result, gc] = await Promise.all([
      read(() => window.rog.getThermalGuardian()),
      read(() => window.rog.getGamingCap()),
    ]);
    if (request !== guardianRequest) return;
    if (!result) {
      note(t('power.thermalError'), () => { note(t('power.thermalLoading')); renderThermalGuardian(); });
      return;
    }

    thermalState = result;
    section.innerHTML = '';
    section.replaceChildren();

    const header = document.createElement('div');
    header.className = 'power-control-header';
    const labelSpan = document.createElement('span');
    labelSpan.className = 'power-control-label';
    labelSpan.textContent = tf('power.guardian.title', 'GUARDIÁN CPU/GPU');
    const statusBadge = document.createElement('span');
    statusBadge.className = 'power-thermal-status' + (result.active ? ' active' : '');
    statusBadge.textContent = result.active ? t('power.thermalActive') : t('power.thermalInactive');
    header.appendChild(labelSpan);
    header.appendChild(statusBadge);
    section.appendChild(header);

    const desc = document.createElement('span');
    desc.className = 'power-control-tooltip';
    desc.textContent = tf('power.guardian.desc',
      'Automático conservador: mantiene CPU y GPU bajo los techos elegidos. Primero sube ventiladores/perfil térmico; si no basta, baja Dynamic Boost y PL2. Respeta el cap de ventiladores configurado en Ventiladores.');
    section.appendChild(desc);

    if (!result.scriptExists) {
      const warn = document.createElement('p');
      warn.className = 'power-control-reason';
      warn.textContent = t('power.thermalNotInstalled');
      section.appendChild(warn);
      return;
    }

    // Selector de modo: Protección (recorta potencia si hace falta) vs
    // Gaming (solo ventiladores, sin throttling — para jugar tranquilo).
    let selectedMode = result.mode === 'gaming' ? 'gaming' : 'protection';
    const modeRow = document.createElement('div');
    modeRow.className = 'power-control-row power-guardian-mode';
    const modeLabel = document.createElement('span');
    modeLabel.className = 'power-control-unit power-guardian-row-label';
    modeLabel.textContent = tf('power.guardian.modeLabel', 'Modo') + ':';
    modeRow.appendChild(modeLabel);
    const modeSeg = document.createElement('div');
    modeSeg.className = 'v25-segs power-guardian-modeseg';
    const modeBtns = {};
    [
      ['protection', tf('power.guardian.modeProtection', 'Protección')],
      ['gaming', tf('power.guardian.modeGaming', 'Gaming')],
    ].forEach(([key, lbl]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'v25-seg';
      b.setAttribute('aria-pressed', String(selectedMode === key));
      if (selectedMode === key) b.classList.add('on');
      b.textContent = lbl;
      b.title = key === 'gaming'
        ? tf('power.guardian.modeGamingTip', 'Solo ventiladores al máximo: nunca recorta potencia, así no hay thermal throttling mientras juegas. Techos altos (95°C/87°C).')
        : tf('power.guardian.modeProtectionTip', 'Sube ventiladores y, si el calor persiste, recorta Dynamic Boost/PL2 para proteger el equipo. Uso general.');
      b.addEventListener('click', () => {
        selectedMode = key;
        Object.values(modeBtns).forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-pressed', 'false'); });
        b.classList.add('on');
        b.setAttribute('aria-pressed', 'true');
        // En Gaming subimos los techos por defecto si seguían en los de Protección.
        if (key === 'gaming') {
          if (Number(cpuRow.slider.value) <= 92) { cpuRow.slider.value = 95; cpuRow.num.value = 95; }
          if (Number(gpuRow.slider.value) <= 83) { gpuRow.slider.value = 87; gpuRow.num.value = 87; }
        }
        modeDesc.textContent = key === 'gaming' ? b.title : modeBtns.protection.title;
        const gShow = key === 'gaming' ? '' : 'none';
        gamingCapRow.style.display = gShow;
        gamingCapHint.style.display = gShow;
      });
      modeBtns[key] = b;
      modeSeg.appendChild(b);
    });
    modeRow.appendChild(modeSeg);
    section.appendChild(modeRow);
    const modeDesc = document.createElement('span');
    modeDesc.className = 'power-control-tooltip';
    modeDesc.textContent = modeBtns[selectedMode].title;
    section.appendChild(modeDesc);

    const cpuRow = buildGuardianTempRow(
      tf('power.guardian.cpuCeiling', 'Techo CPU'),
      result.cpuCeiling || 92,
      70,
      100
    );
    const gpuRow = buildGuardianTempRow(
      tf('power.guardian.gpuCeiling', 'Techo GPU'),
      result.gpuCeiling || result.ceiling || 83,
      70,
      87
    );
    section.appendChild(cpuRow.row);
    section.appendChild(gpuRow.row);

    // Tope de ventiladores SOLO para Gaming (default = máximo medido).
    const gamingCapRow = document.createElement('div');
    gamingCapRow.className = 'power-control-row power-guardian-gamingcap';
    const gcLabel = document.createElement('span');
    gcLabel.className = 'power-control-unit power-guardian-row-label';
    gcLabel.textContent = tf('power.guardian.gamingCap', 'Tope ventiladores Gaming') + ':';
    gamingCapRow.appendChild(gcLabel);
    const gcInput = document.createElement('input');
    gcInput.type = 'number';
    gcInput.className = 'power-numbox';
    gcInput.min = 2000;
    gcInput.max = (gc && gc.maxRpm) || 9000;
    gcInput.step = 100;
    gcInput.value = (gc && (gc.rpm || gc.maxRpm)) || '';
    gcInput.placeholder = gc && gc.maxRpm ? String(gc.maxRpm) : t('common.max');
    gamingCapRow.appendChild(gcInput);
    const gcUnit = document.createElement('span');
    gcUnit.className = 'power-control-unit';
    gcUnit.textContent = 'RPM';
    gamingCapRow.appendChild(gcUnit);
    const gamingCapHint = document.createElement('span');
    gamingCapHint.className = 'power-control-tooltip';
    gamingCapHint.textContent = tf('power.guardian.gamingCapHint',
      'Solo en Gaming: los ventiladores pueden subir hasta este tope (default = máximo medido). Súbelo para enfriar más; bájalo por ruido.');
    gcInput.addEventListener('change', async () => {
      const r = await window.rog.setGamingCap(Number(gcInput.value));
      if (r && r.ok) {
        powerToast(tf('power.guardian.gamingCapSaved', 'Tope de Gaming: {v} RPM ✓')
          .replace('{v}', r.rpm || gcInput.value));
      }
    });
    const gShow = selectedMode === 'gaming' ? '' : 'none';
    gamingCapRow.style.display = gShow;
    gamingCapHint.style.display = gShow;
    section.appendChild(gamingCapRow);
    section.appendChild(gamingCapHint);

    const fanNote = document.createElement('p');
    fanNote.className = 'power-guardian-note';
    fanNote.innerHTML = `<b>${tf('power.guardian.fanCap', 'Tope de ventiladores')}:</b> ` +
      escapeHtmlLocal(tf('power.guardian.fanCapBody',
        'El guardián usa el cap global que ya configuraste en Ventiladores. Si quieres menos ruido, baja ese cap; si quieres más protección térmica, súbelo.'));
    section.appendChild(fanNote);

    // Simulación: ON por defecto en el primer enable; si ya hay servicio, se
    // respeta lo que dice el override (result.dry).
    const simBox = document.createElement('label');
    simBox.className = 'power-control-row power-guardian-sim';
    const simCheck = document.createElement('input');
    simCheck.type = 'checkbox';
    simCheck.checked = (result.active || result.enabled) ? !!result.dry : true;
    const simText = document.createElement('span');
    simText.className = 'power-control-unit';
    simText.textContent = tf('power.guardian.sim', 'Simulación (no toca el hardware)');
    simBox.appendChild(simCheck);
    simBox.appendChild(simText);
    section.appendChild(simBox);
    const simHint = document.createElement('span');
    simHint.className = 'power-control-tooltip';
    simHint.textContent = tf('power.guardian.simHint',
      'Recomendado la primera vez: el guardián solo registra qué haría (journal y última decisión). Desactívala para que recorte potencia de verdad.');
    section.appendChild(simHint);

    // Última decisión (JSON del guardián): decisión · motivo · temps.
    const ld = result.lastDecision;
    if (ld && ld.decision) {
      const v = ld.values || {};
      const dec = document.createElement('p');
      dec.className = 'power-guardian-note';
      const simTag = Number(v.sim) === 1 ? ` (${tf('power.guardian.simulated', 'simulada')})` : '';
      dec.innerHTML = `<b>${tf('power.guardian.lastDecision', 'Última decisión')}:</b> ` +
        escapeHtmlLocal(`${ld.decision} · ${ld.reason || ''}${simTag} — CPU ${v.cpu ?? '-'}°C GPU ${v.gpu ?? '-'}°C · PL2 ${v.pl2 ?? '-'} · DB ${v.db ?? '-'}`);
      section.appendChild(dec);
    }

    section.appendChild(renderGuardianCost());

    const toggleBtn = document.createElement('button');
    toggleBtn.className = 'v25-btn power-thermal-toggle';
    toggleBtn.textContent = result.active ? t('power.thermalDisable') : t('power.thermalEnable');
    toggleBtn.addEventListener('click', async () => {
      const enabling = !result.active;
      toggleBtn.disabled = true;
      toggleBtn.textContent = t('power.thermalApplying');
      let res;
      try {
        res = await window.rog.setThermalGuardian({
          enabled: enabling,
          cpuCeiling: Number(cpuRow.slider.value),
          gpuCeiling: Number(gpuRow.slider.value),
          mode: selectedMode,
          dry: simCheck.checked,
        });
      } catch (err) {
        console.warn('[power] guardian:', err);
        powerToast(t('power.guardian.failed'), 'err');
        toggleBtn.disabled = false;
        toggleBtn.textContent = result.active ? t('power.thermalDisable') : t('power.thermalEnable');
        return;
      }
      if (!res || res.ok === false) {
        console.warn('[power] guardian:', res && res.err);
        powerToast(t('power.guardian.failed'), 'err');
        toggleBtn.disabled = false;
        toggleBtn.textContent = result.active ? t('power.thermalDisable') : t('power.thermalEnable');
        return;
      }
      powerToast(enabling ? `${tf('power.guardian.title', 'GUARDIÁN CPU/GPU')}: ${t('power.thermalActive')} ✓` : `${tf('power.guardian.title', 'GUARDIÁN CPU/GPU')}: ${t('power.thermalInactive')} ✓`, 'ok');
      await renderThermalGuardian(); // refresca con el estado real
    });
    section.appendChild(toggleBtn);
  }

  function buildGuardianTempRow(label, value, min, max) {
    const row = document.createElement('div');
    row.className = 'power-control-row power-thermal-row';

    const rowLabel = document.createElement('span');
    rowLabel.className = 'power-control-unit power-guardian-row-label';
    rowLabel.textContent = label + ':';
    row.appendChild(rowLabel);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'power-slider';
    slider.min = min;
    slider.max = max;
    slider.step = 1;
    slider.value = Math.max(min, Math.min(max, Number(value) || Math.round((min + max) / 2)));
    row.appendChild(slider);

    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'power-numbox';
    num.min = min;
    num.max = max;
    num.value = slider.value;
    row.appendChild(num);

    const unit = document.createElement('span');
    unit.className = 'power-control-unit';
    unit.textContent = '°C';
    row.appendChild(unit);

    slider.addEventListener('input', () => { num.value = slider.value; });
    num.addEventListener('input', () => {
      const clamped = Math.max(min, Math.min(max, Number(num.value) || Number(slider.value)));
      num.value = clamped;
      slider.value = clamped;
    });

    return { row, slider, num };
  }

  function renderGuardianCost() {
    const box = document.createElement('div');
    box.className = 'power-guardian-cost';
    const priceKey = 'rogPowerKwhPrice';
    const defaultPrice = 0.18;
    let price = Number(localStorage.getItem(priceKey));
    if (!Number.isFinite(price) || price <= 0) price = defaultPrice;
    const cpuW = Number(latestStats?.cpu_watts || 0);
    const gpuW = Number(latestStats?.gpu?.active?.power || 0);
    const totalW = Math.max(0, cpuW + gpuW);
    const hourly = (totalW / 1000) * price;

    const label = document.createElement('span');
    label.className = 'power-control-label';
    label.textContent = tf('power.guardian.cost', 'Costo estimado');
    box.appendChild(label);

    const row = document.createElement('div');
    row.className = 'power-guardian-cost-row';
    const body = document.createElement('span');
    body.className = 'power-control-tooltip';
    body.textContent = tf('power.guardian.costBody',
      'Con los watts actuales del stream, una hora costaría aprox. {cost}. Edita el precio por kWh si tu tarifa es distinta.',
      { cost: `$${hourly.toFixed(3)}/h` });
    row.appendChild(body);

    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'power-numbox';
    input.min = '0.01';
    input.step = '0.01';
    input.value = price.toFixed(2);
    input.title = 'USD/kWh';
    input.addEventListener('change', () => {
      const next = Number(input.value);
      if (Number.isFinite(next) && next > 0) localStorage.setItem(priceKey, String(next));
      renderThermalGuardian();
    });
    row.appendChild(input);
    box.appendChild(row);

    return box;
  }

  function escapeHtmlLocal(s) {
    if (typeof escapeHtml === 'function') return escapeHtml(s);
    return window.RogUiUtils.escapeHtml(s, false);
  }

  // AMD GPU section (amdgpu-panel.js) appended to the GPU tab; resolves to the card count.
  function renderAmdGpu(gpuPanel) {
    if (!gpuPanel || !window.RogAmdGpu) return Promise.resolve(0);
    const box = document.createElement('div');
    box.id = 'power-amd-gpu';
    gpuPanel.appendChild(box);
    return window.RogAmdGpu.render(box).then((n) => { if (!n) box.remove(); return n; }).catch(() => 0);
  }

  /* ================================================================
     switchTab — cambia entre CPU y GPU.
  ================================================================= */
  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('#power-tabs button').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.tab === tab);
      btn.setAttribute('aria-pressed', String(btn.dataset.tab === tab));
    });
    const cpuPanel = $('power-cpu-panel');
    const gpuPanel = $('power-gpu-panel');
    const guardianPanel = $('power-guardian-panel');
    if (cpuPanel) cpuPanel.classList.toggle('active', tab === 'cpu');
    if (gpuPanel) gpuPanel.classList.toggle('active', tab === 'gpu');
    if (guardianPanel) guardianPanel.classList.toggle('active', tab === 'guardian');
  }

  /* ================================================================
     closePowerModal
  ================================================================= */
  function closePowerModal() {
    $('power-modal').classList.add('hidden');
    generation++;
    if (returnFocus && returnFocus.isConnected && returnFocus.focus) returnFocus.focus();
  }

  /* ================================================================
     PANEL AVANZADO — marca + componente → docs oficiales + rangos seguros.
     Consume window.rog.getDeviceDocs() si existe; si no, hace fetch del JSON
     (creado por A-POWER-BE). Tolera que el archivo aún no exista.
  ================================================================= */

  // rutas relativas (file://) desde renderer/index.html hacia src/rog_monitor/.
  const DEVICE_DOCS_PATHS = [
    '../../src/rog_monitor/device_docs.json',
    '../src/rog_monitor/device_docs.json',
    'device_docs.json',
  ];

  async function loadDeviceDocs() {
    if (deviceDocs !== null) return deviceDocs;
    // 1) IPC nuevo, si A-POWER-BE/main lo expusieron
    if (window.rog && typeof window.rog.getDeviceDocs === 'function') {
      const res = await read(() => window.rog.getDeviceDocs());
      if (res && (res.vendors || res.docs || Array.isArray(res))) {
        deviceDocs = normalizeDocs(res);
        return deviceDocs;
      }
    }
    // 2) fetch directo del JSON (file://). Tolera ausencia.
    for (const p of DEVICE_DOCS_PATHS) {
      try {
        const r = await fetch(p);
        if (r && r.ok) {
          const json = await r.json();
          deviceDocs = normalizeDocs(json);
          return deviceDocs;
        }
      } catch (_) { /* siguiente ruta */ }
    }
    return null; // not read: nothing is cached, so trying again reads again
  }

  /* normalizeDocs — acepta varias formas posibles del JSON de A-POWER-BE y lo
     reduce a una lista de entradas {vendor, component_class, safe_range_rules,
     official_docs:[{title,url}]}. Robusto ante esquema aún no congelado. */
  function normalizeDocs(json) {
    let entries = [];
    if (Array.isArray(json)) {
      entries = json;
    } else if (json && Array.isArray(json.entries)) {
      entries = json.entries;
    } else if (json && Array.isArray(json.docs)) {
      entries = json.docs;
    } else if (json && json.vendors && typeof json.vendors === 'object') {
      // forma { vendors: { ASUS: { components: { "GPU-laptop": {...} } } } }
      for (const [vendor, vobj] of Object.entries(json.vendors)) {
        const comps = (vobj && (vobj.components || vobj.component_classes)) || {};
        for (const [cc, cobj] of Object.entries(comps)) {
          entries.push(Object.assign({ vendor, component_class: cc }, cobj));
        }
      }
    } else if (json && typeof json === 'object') {
      // forma plana { "ASUS": { "GPU-laptop": {...} } }
      for (const [vendor, vobj] of Object.entries(json)) {
        if (!vobj || typeof vobj !== 'object' || vendor.startsWith('_')) continue;
        for (const [cc, cobj] of Object.entries(vobj)) {
          if (!cobj || typeof cobj !== 'object') continue;
          entries.push(Object.assign({ vendor, component_class: cc }, cobj));
        }
      }
    }
    // normalizar campos por entrada
    return entries.map((e) => ({
      vendor: e.vendor || e.brand || '—',
      component_class: e.component_class || e.component || e.class || '—',
      safe_range_rules: e.safe_range_rules || e.safe_ranges || e.safe_range || e.rules || '',
      official_docs: Array.isArray(e.official_docs) ? e.official_docs
        : (Array.isArray(e.docs) ? e.docs
        : (Array.isArray(e.links) ? e.links : [])),
      models: Array.isArray(e.models) ? e.models : [],
      safe_range_rules_i18n: e.safe_range_rules_i18n || e.i18n || null,
      source: e.source || e.cite || '',
    })).filter((e) => e.vendor && e.component_class);
  }

  async function toggleAdvancedPanel() {
    const panel = $('power-advanced-panel');
    if (!panel) return;
    if (panel.classList.contains('hidden')) {
      panel.classList.remove('hidden'); // at once: the read answers inside it
      const btn = $('power-advanced-btn');
      if (btn) { btn.classList.add('active'); btn.setAttribute('aria-expanded', 'true'); }
      refreshApplyState();
      await renderAdvancedPanel();
    } else {
      closeAdvancedPanel();
    }
    refreshApplyState();
  }

  function closeAdvancedPanel() {
    const panel = $('power-advanced-panel');
    if (panel) panel.classList.add('hidden');
    const btn = $('power-advanced-btn');
    if (btn) { btn.classList.remove('active'); btn.setAttribute('aria-expanded', 'false'); }
  }

  async function renderAdvancedPanel() {
    const panel = $('power-advanced-panel');
    if (!panel) return;
    panel.innerHTML = `<p class="dim" style="padding:0.6rem">${t('power.loading')}</p>`;

    const docs = await loadDeviceDocs();
    panel.innerHTML = '';
    panel.replaceChildren();

    // título + intro del panel
    const intro = document.createElement('p');
    intro.className = 'power-advanced-intro';
    intro.textContent = tf('power.advanced.intro',
      'Modo avanzado: elige marca y componente para ver la documentación oficial y los rangos seguros. Estos límites varían por modelo; consulta siempre la fuente oficial antes de salir del rango seguro.');
    panel.appendChild(intro);

    if (!docs) {
      const failed = document.createElement('p');
      failed.className = 'power-status-note';
      failed.textContent = t('power.unread_docs');
      panel.appendChild(failed);
      panel.appendChild(retryButton(renderAdvancedPanel));
      appendAdvancedAck(panel);
      return;
    }
    if (docs.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'power-control-reason';
      empty.textContent = tf('power.advanced.unavailable',
        'La base de documentación de dispositivos aún no está disponible. Igual puedes ajustar dentro de los rangos seguros detectados para tu equipo.');
      panel.appendChild(empty);
      appendAdvancedAck(panel);
      return;
    }

    // selectores marca + componente
    const selRow = document.createElement('div');
    selRow.className = 'power-advanced-selrow';

    const vendors = Array.from(new Set(docs.map((d) => d.vendor))).sort();
    const vendorSel = document.createElement('select');
    vendorSel.className = 'power-advanced-select';
    vendorSel.setAttribute('aria-label', tf('power.advanced.brand', 'Marca'));
    addPlaceholderOption(vendorSel, tf('power.advanced.brand', 'Marca'));
    vendors.forEach((v) => vendorSel.appendChild(option(v, v)));

    const compSel = document.createElement('select');
    compSel.className = 'power-advanced-select';
    compSel.setAttribute('aria-label', tf('power.advanced.component', 'Componente'));
    addPlaceholderOption(compSel, tf('power.advanced.component', 'Componente'));
    compSel.disabled = true;

    const modelInput = document.createElement('input');
    modelInput.className = 'power-advanced-select power-advanced-search';
    modelInput.type = 'search';
    modelInput.placeholder = tf('power.advanced.modelPlaceholder', 'Buscar: RTX 4080, 14900HX, Legion...');
    modelInput.setAttribute('aria-label', tf('power.advanced.model', 'Modelo / SKU'));
    modelInput.setAttribute('list', 'power-advanced-model-list');

    const modelList = document.createElement('datalist');
    modelList.id = 'power-advanced-model-list';
    Array.from(new Set(docs.flatMap((d) => d.models || [])))
      .sort((a, b) => String(a).localeCompare(String(b)))
      .forEach((m) => modelList.appendChild(option(m, m)));

    selRow.appendChild(labeled(tf('power.advanced.brand', 'Marca'), vendorSel));
    selRow.appendChild(labeled(tf('power.advanced.component', 'Componente'), compSel));
    selRow.appendChild(labeled(tf('power.advanced.model', 'Modelo / SKU'), modelInput));
    panel.appendChild(selRow);
    panel.appendChild(modelList);

    const tools = document.createElement('div');
    tools.className = 'power-advanced-tools';
    const supportedBtn = document.createElement('button');
    supportedBtn.type = 'button';
    supportedBtn.className = 'v25-btn';
    supportedBtn.textContent = tf('power.advanced.showSupported', 'Ver soportados');
    const supportedMeta = document.createElement('span');
    supportedMeta.className = 'power-advanced-supported-meta';
    supportedMeta.textContent = tf('power.advanced.supportedSummary',
      '{count} entradas actuales en la base de documentación.', { count: docs.length });
    tools.appendChild(supportedBtn);
    tools.appendChild(supportedMeta);
    panel.appendChild(tools);

    const result = document.createElement('div');
    result.className = 'power-advanced-result';
    panel.appendChild(result);
    let showSupported = false;

    function refreshComponents() {
      const v = vendorSel.value;
      compSel.innerHTML = '';
      addPlaceholderOption(compSel, tf('power.advanced.component', 'Componente'));
      const comps = Array.from(new Set(
        docs.filter((d) => d.vendor === v).map((d) => d.component_class))).sort();
      comps.forEach((c) => compSel.appendChild(option(c, componentLabel(c))));
      compSel.disabled = !v;
      result.innerHTML = '';
    }

    function refreshResult() {
      const v = vendorSel.value;
      const c = compSel.value;
      const q = modelInput.value.trim();
      result.innerHTML = '';
      const matches = showSupported ? filterDocEntries(docs, v, c, q || '') : filterDocEntries(docs, v, c, q);
      if (!matches.length) {
        if (v || c || q) {
          const empty = document.createElement('p');
          empty.className = 'power-control-reason';
          empty.textContent = t('power.no_matches');
          result.appendChild(empty);
        }
        return;
      }

      const title = document.createElement('div');
      title.className = 'power-advanced-doclabel';
      title.textContent = `${tf('power.advanced.matches', 'Coincidencias')}: ${matches.length}`;
      result.appendChild(title);
      matches.slice(0, 8).forEach((entry) => result.appendChild(renderDocEntry(entry)));
    }

    vendorSel.addEventListener('change', () => { refreshComponents(); refreshResult(); });
    compSel.addEventListener('change', refreshResult);
    modelInput.addEventListener('input', refreshResult);
    supportedBtn.addEventListener('click', () => {
      showSupported = !showSupported;
      supportedBtn.textContent = showSupported
        ? tf('power.advanced.hideSupported', 'Ocultar soportados')
        : tf('power.advanced.showSupported', 'Ver soportados');
      refreshResult();
    });

    appendAdvancedAck(panel);
  }

  function filterDocEntries(docs, vendor, component, query) {
    const q = String(query || '').trim().toLowerCase();
    return docs.filter((entry) => {
      if (vendor && entry.vendor !== vendor) return false;
      if (component && entry.component_class !== component) return false;
      if (!q) return true;
      return docSearchText(entry).includes(q);
    });
  }

  function docSearchText(entry) {
    const parts = [
      entry.vendor,
      entry.component_class,
      entry.source,
      typeof entry.safe_range_rules === 'string'
        ? entry.safe_range_rules
        : JSON.stringify(entry.safe_range_rules || ''),
      ...(entry.models || []),
      ...((entry.official_docs || []).flatMap((d) => [d.title, d.url, d.name])),
    ];
    return parts.filter(Boolean).join(' ').toLowerCase();
  }

  function renderDocEntry(entry) {
    const box = document.createElement('div');
    box.className = 'power-advanced-entry';

    const heading = document.createElement('div');
    heading.className = 'power-advanced-entry-title';
    heading.textContent = `${entry.vendor} · ${componentLabel(entry.component_class)}`;
    box.appendChild(heading);

    if (entry.safe_range_rules) {
      const rules = document.createElement('div');
      rules.className = 'power-advanced-rules';
      const rlabel = document.createElement('strong');
      rlabel.textContent = tf('power.advanced.safeRangeRules', 'Rangos seguros') + ': ';
      rules.appendChild(rlabel);
      const rtext = document.createElement('span');
      rtext.textContent = safeRuleText(entry);
      rules.appendChild(rtext);
      box.appendChild(rules);
    }

    if (entry.models && entry.models.length) {
      const models = document.createElement('div');
      models.className = 'power-advanced-models';
      const label = document.createElement('strong');
      label.textContent = tf('power.advanced.models', 'Modelos / familias') + ': ';
      models.appendChild(label);
      entry.models.slice(0, 18).forEach((m) => {
        const chip = document.createElement('span');
        chip.className = 'power-advanced-model-chip';
        chip.textContent = m;
        models.appendChild(chip);
      });
      if (entry.models.length > 18) {
        const more = document.createElement('span');
        more.className = 'power-advanced-model-chip muted';
        more.textContent = `+${entry.models.length - 18}`;
        models.appendChild(more);
      }
      box.appendChild(models);
    }

    const docs = entry.official_docs || [];
    if (docs.length) {
      const dlabel = document.createElement('div');
      dlabel.className = 'power-advanced-doclabel';
      dlabel.textContent = tf('power.advanced.officialDocs', 'Documentación oficial') + ':';
      box.appendChild(dlabel);

      const ul = document.createElement('ul');
      ul.className = 'power-advanced-links';
      docs.forEach((d) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = d.url || '#';
        a.textContent = d.title || d.url || d.name || '—';
        a.rel = 'noopener noreferrer';
        a.target = '_blank';
        // abrir en el navegador externo del SO en lugar de dentro de Electron
        a.addEventListener('click', (e) => {
          e.preventDefault();
          openExternal(d.url);
        });
        li.appendChild(a);
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }

    if (entry.source) {
      const src = document.createElement('div');
      src.className = 'power-advanced-source';
      src.textContent = tf('power.advanced.source', 'Fuente') + ': ' + entry.source;
      box.appendChild(src);
    }
    return box;
  }

  function currentLang() {
    return window.i18n && typeof window.i18n.get === 'function' ? window.i18n.get() : 'en';
  }

  function safeRuleText(entry) {
    const lang = currentLang();
    const localized = entry.safe_range_rules_i18n;
    if (localized && typeof localized === 'object') {
      return localized[lang] || localized.es || localized.en || '';
    }
    const rules = entry.safe_range_rules;
    if (typeof rules === 'string') return rules;
    if (rules && typeof rules === 'object') {
      return rules[`text_${lang}`] || rules.text_es || rules.text || JSON.stringify(rules);
    }
    return '';
  }

  function openExternal(url) {
    if (!url) return;
    if (window.rog && typeof window.rog.openExternal === 'function') {
      try { window.rog.openExternal(url); return; } catch (_) {}
    }
    try { window.open(url, '_blank', 'noopener'); } catch (_) {}
  }

  function appendAdvancedAck(panel) {
    const ackWrap = document.createElement('label');
    ackWrap.className = 'power-advanced-ack';
    const ack = document.createElement('input');
    ack.type = 'checkbox';
    ack.id = 'power-advanced-ack';
    ack.checked = advancedAck;
    const span = document.createElement('span');
    span.textContent = ' ' + tf('power.advanced.ack', 'Entiendo los riesgos');
    ackWrap.appendChild(ack);
    ackWrap.appendChild(span);
    panel.appendChild(ackWrap);

    ack.addEventListener('change', () => {
      advancedAck = ack.checked;
      refreshApplyState();
    });
  }

  /* helpers DOM del panel avanzado */
  function option(value, label) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    return o;
  }
  function addPlaceholderOption(sel, text) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = '— ' + text + ' —';
    sel.appendChild(o);
  }
  function labeled(labelText, el) {
    const w = document.createElement('label');
    w.className = 'power-advanced-field';
    const l = document.createElement('span');
    l.className = 'power-advanced-fieldlabel';
    l.textContent = labelText;
    w.appendChild(l);
    w.appendChild(el);
    return w;
  }
  const COMPONENT_LABELS = {
    'CPU-laptop': ['power.advanced.cc.cpuLaptop', 'CPU (portátil)'],
    'CPU-desktop': ['power.advanced.cc.cpuDesktop', 'CPU (escritorio)'],
    'GPU-laptop': ['power.advanced.cc.gpuLaptop', 'GPU (portátil)'],
    'GPU-desktop': ['power.advanced.cc.gpuDesktop', 'GPU (escritorio)'],
  };
  function componentLabel(cc) {
    const e = COMPONENT_LABELS[cc];
    return e ? tf(e[0], e[1]) : cc;
  }

  /* ================================================================
     applyPower — DETECCIÓN POR-CAMBIO + confirmación + setPowerControl.
     El resumen menciona SOLO los controles que se movieron (old→new).
  ================================================================= */
  async function applyPower() {
    if (Object.keys(pendingChanges).length === 0) return;

    // Si el panel avanzado está abierto, exigir el check "Entiendo los riesgos".
    if (!isAdvancedPanelHidden() && !advancedAck) {
      powerToast(tf('power.advanced.needAck',
        'Marca "Entiendo los riesgos" en el panel Avanzado para aplicar.'), 'warn');
      return;
    }

    const changes = buildChangeList();
    if (changes.length === 0) return;

    // resumen: SOLO lo que se movió
    const beyond = changes.filter((c) => c.beyondSafe);

    // Single pre-confirm: shows exactly what changes, warns about beyond-safe values
    // and that pkexec will ask for the user's password — no stacked dialogs.
    const changeLines = changes.map((c) => {
      const flag = c.beyondSafe ? ' ⚠' : '';
      return '  • ' + tf('power.danger.moved', 'Moviste {label} {from}→{to} {unit}', {
        label: c.label, from: c.from, to: c.to, unit: c.unit,
      }) + flag;
    });

    let msg =
      tf('power.confirm.onlyChanged', 'Vas a aplicar SOLO estos cambios:') + '\n' +
      changeLines.join('\n') + '\n\n' +
      tf('power.confirm.rails',
        'Los valores van acotados a los rangos seguros de tu dispositivo (doble recorte) y el firmware impone sus propios topes. Si algo falla, reinicia y usa Reset a fábrica; estos cambios no sobreviven a un apagón forzado.');

    if (beyond.length > 0) {
      msg += '\n\n' + tf('power.confirm.beyondBody',
        'Estos valores superan el rango seguro recomendado para tu dispositivo. El riesgo de inestabilidad o daño es MAYOR — los cambios marcados con ⚠ están fuera de ese rango.');
    }

    msg += '\n\n' + tf('power.confirm.pkexec',
      'Se pedirá tu contraseña de administrador (pkexec) para escribir en el firmware. ROG Monitor no almacena tu contraseña.');
    // Transparencia: muestra el comando literal que se ejecutará.
    const _powerCmd = (window.RogCommands || []).find((c) => c.what === 'cmd.power.what');
    if (_powerCmd) msg += '\n\n$ ' + _powerCmd.argv;

    if (!(await window.rogConfirm(msg, {
      title: tf('power.confirm.title', 'CENTRO DE PODER — Confirmar cambios'),
      okLabel: tf('power.confirm.continueBtn', 'CONTINUAR Y APLICAR'),
    }))) return;

    const applyBtn = $('power-apply');
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = tf('power.applying', 'APLICANDO…');
    }

    let result;
    try {
      result = await window.rog.setPowerControl(pendingChanges);
    } catch (err) {
      console.warn('[power] apply:', err);
      powerToast(t('power.apply_failed'), 'err');
      if (applyBtn) { applyBtn.disabled = false; applyBtn.textContent = tf('power.apply', 'APLICAR'); }
      return;
    }

    if (applyBtn) applyBtn.textContent = tf('power.apply', 'APLICAR');

    if (!result || result.ok === false) {
      console.warn('[power] apply:', result && result.err);
      powerToast(t('power.apply_failed'), 'err');
      if (applyBtn) applyBtn.disabled = false;
      return;
    }

    // actualizar estado local con los valores frescos del hardware
    if (result.controls) {
      powerState.controls = result.controls;
    }

    pendingChanges = {};
    if (applyBtn) applyBtn.disabled = true;

    // refrescar los paneles con los nuevos valores del hardware
    await openPowerModal();
    powerToast(t('power.applied_ok'), 'ok');
  }

  /* ================================================================
     resetPower — restaura todos los valores a fábrica.
  ================================================================= */
  async function resetPower() {
    if (!(await window.rogConfirm(
      tf('power.reset.title', 'RESET A FÁBRICA') + '\n\n' +
      tf('power.reset.body',
        'Restaura los límites de potencia a los valores con los que vino tu equipo, detectados y guardados la primera vez que abriste la app.') + '\n\n' +
      tf('power.reset.question', '¿Continuar?'),
      { title: tf('power.reset.title', 'RESET A FÁBRICA') }
    ))) return;

    const resetBtn = $('power-reset');
    if (resetBtn) { resetBtn.disabled = true; resetBtn.textContent = tf('power.resetting', 'RESETEANDO…'); }

    let result;
    try {
      result = await window.rog.resetPowerControl();
    } catch (err) {
      console.warn('[power] reset:', err);
      powerToast(t('power.reset_failed'), 'err');
      if (resetBtn) { resetBtn.disabled = false; resetBtn.textContent = tf('power.reset', 'RESET A FÁBRICA'); }
      return;
    }

    if (resetBtn) resetBtn.textContent = tf('power.reset', 'RESET A FÁBRICA');

    if (!result || result.ok === false) {
      console.warn('[power] reset:', result && result.err);
      powerToast(t('power.reset_failed'), 'err');
      if (resetBtn) resetBtn.disabled = false;
      return;
    }

    if (resetBtn) resetBtn.disabled = false;
    pendingChanges = {};

    // refrescar toda la UI con los valores de fábrica
    await openPowerModal();
    powerToast(t('power.reset_ok'), 'ok');
  }

  /* ================================================================
     powerToast — usa el toast global si está disponible, o una
     implementación local como fallback.
     kind: 'ok' | 'warn' | 'err' (default 'ok')
  ================================================================= */
  function powerToast(msg, kind) {
    const k = kind || 'ok';
    if (typeof toast === 'function') {
      toast(msg, k);
    } else {
      // fallback: no innerHTML variant support, plain text
      const el = $('toast');
      if (el) {
        el.textContent = msg;
        el.classList.remove('hidden', 'toast-ok', 'toast-warn', 'toast-err');
        el.classList.add('toast-' + k);
        setTimeout(() => el.classList.add('hidden'), 5000);
      }
    }
  }

  /* ================================================================
     INICIALIZACIÓN — wiring de eventos después de que el DOM cargue.
  ================================================================= */
  document.addEventListener('DOMContentLoaded', () => {
    // botón PODER en la topbar
    const powerBtn = $('power-btn');
    if (powerBtn) powerBtn.addEventListener('click', openPowerModal);

    // the buttons and tabs of index.html take the new look
    const look = (el, ...classes) => { if (el) { el.classList.remove('ghost'); el.classList.add(...classes); } };
    look($('power-advanced-btn'), 'v25-btn');
    look($('power-apply'), 'v25-btn', 'sug');
    look($('power-reset'), 'v25-btn', 'dang');
    look($('power-cancel'), 'v25-btn');
    look($('power-tabs'), 'v25-segs');
    // their strings in index.html are stored in capitals: use this page's sentence-case ones
    for (const [id, key] of [['power-apply', 'power.apply'], ['power-reset', 'power.reset']]) {
      const b = $(id);
      if (b) { b.setAttribute('data-i18n', key); b.textContent = t(key); }
    }
    document.querySelectorAll('#power-tabs button').forEach((btn) => {
      look(btn, 'v25-seg');
      btn.classList.remove('active');
      if (btn.dataset.tab === activeTab) btn.classList.add('on');
    });

    // Escape closes, unless it is answering a question on top of this dialog. On the document:
    // it runs before the window listeners, while that question is still open.
    document.addEventListener('keydown', (e) => {
      const dialog = $('power-modal');
      const question = $('confirm-modal');
      if (e.key !== 'Escape' || e.defaultPrevented || !dialog || dialog.classList.contains('hidden')) return;
      if (question && !question.classList.contains('hidden')) return;
      e.preventDefault?.();
      closePowerModal();
    }, true);

    // botón AVANZADO
    const advBtn = $('power-advanced-btn');
    if (advBtn) advBtn.addEventListener('click', toggleAdvancedPanel);

    // pestañas CPU / GPU
    document.querySelectorAll('#power-tabs button').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    if (window.i18n && typeof window.i18n.onChange === 'function') {
      window.i18n.onChange(() => {
        const modal = $('power-modal');
        if (!modal || modal.classList.contains('hidden')) return;
        try { window.i18n.apply(modal); } catch (_) {}
        document.querySelectorAll('#power-modal .power-control.locked').forEach((block) => {
          const ctrl = powerState?.controls?.[block.dataset.key];
          if (!ctrl) return;
          block.querySelector('.power-control-reason').textContent = window.RogCapabilityReasons.reasonText(ctrl,
            CLOCK_OFFSET_KEYS.includes(block.dataset.key) ? t('power.nvmlUnavailable')
              : tf('power.notAvailableConfig', 'No disponible en esta configuración'));
        });
        try { renderThermalGuardian(); } catch (_) {}
      });
    }

    // botones de acción
    const applyBtn = $('power-apply');
    if (applyBtn) applyBtn.addEventListener('click', applyPower);

    const resetBtn = $('power-reset');
    if (resetBtn) resetBtn.addEventListener('click', resetPower);

    const cancelBtn = $('power-cancel');
    if (cancelBtn) cancelBtn.addEventListener('click', closePowerModal);

    // cerrar al hacer clic en el fondo (backdrop)
    const modal = $('power-modal');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closePowerModal();
      });
    }

    // hacer arrastrable (como los demás modales — usa el mismo makeDraggable)
    if (typeof makeDraggable === 'function') {
      makeDraggable('power-modal');
    }
  });

})();
