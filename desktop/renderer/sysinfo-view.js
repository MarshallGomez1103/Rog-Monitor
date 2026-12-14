/* "My system": the machine's provenance (anti-scam report). Only presents snapshot.provenance
 * (src/rog_monitor/provenance.py): each field with its value, its source and its confidence
 * (reported by the hardware / kernel-OS estimate / not exposed). Does not read hardware.
 * Texts: same table as src/rog_monitor/provenance_view.py (prov.*). */
(function (root) {
  'use strict';

  const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
  /* WORDS:BEGIN */
  const WORDS = {
    "prov.title": ["Mi sistema", "My system", "Mon système", "Il mio sistema", "O meu sistema", "我的系统", "マイシステム", "내 시스템"],
    "prov.menu": ["MI SISTEMA", "MY SYSTEM", "MON SYSTÈME", "IL MIO SISTEMA", "O MEU SISTEMA", "我的系统", "マイシステム", "내 시스템"],
    "prov.menu_tip": ["Procedencia del equipo: fabricante, señales de edad y horas de uso, cada una con su fuente", "System provenance: manufacturer, age signals and usage hours, each with its source", "Provenance du système : fabricant, indices d’âge et heures d’utilisation, chacun avec sa source", "Provenienza del sistema: produttore, indizi di età e ore di utilizzo, ciascuno con la sua fonte", "Proveniência do sistema: fabricante, sinais de idade e horas de uso, cada um com a sua fonte", "系统来源：制造商、使用年限线索和使用时长，均附来源", "システムの来歴：メーカー、経年の手がかり、使用時間（それぞれ取得元付き）", "시스템 이력: 제조사, 사용 기간 단서, 사용 시간(각각 출처 포함)"],
    "prov.intro": ["Cada dato muestra su fuente y su confianza. Lo que Linux no expone se dice, no se adivina.", "Every value shows its source and confidence. What Linux does not expose is stated, never guessed.", "Chaque valeur indique sa source et sa fiabilité. Ce que Linux n’expose pas est signalé, jamais deviné.", "Ogni valore mostra la sua fonte e affidabilità. Ciò che Linux non espone viene indicato, mai indovinato.", "Cada valor mostra a sua fonte e confiança. O que o Linux não expõe é indicado, nunca adivinhado.", "每个数值都标明来源和可信度。Linux 未公开的内容会如实说明，绝不猜测。", "各値に取得元と信頼度を表示します。Linux が公開しない情報は推測せず、その旨を示します。", "모든 값에 출처와 신뢰도를 표시합니다. Linux가 제공하지 않는 정보는 추측하지 않고 그대로 알립니다."],
    "prov.close": ["Cerrar", "Close", "Fermer", "Chiudi", "Fechar", "关闭", "閉じる", "닫기"],
    "prov.source": ["Fuente: {source}", "Source: {source}", "Source : {source}", "Fonte: {source}", "Fonte: {source}", "来源：{source}", "取得元：{source}", "출처: {source}"],
    "prov.ago": ["leído hace {x}", "read {x} ago", "lu il y a {x}", "letto {x} fa", "lido há {x}", "{x}前读取", "{x}前に読み取り", "{x} 전에 읽음"],
    "prov.age_min": ["{n} min", "{n} min", "{n} min", "{n} min", "{n} min", "{n} 分钟", "{n} 分", "{n}분"],
    "prov.age_h": ["{n} h", "{n} h", "{n} h", "{n} h", "{n} h", "{n} 小时", "{n} 時間", "{n}시간"],
    "prov.age_d": ["{n} d", "{n} d", "{n} j", "{n} g", "{n} d", "{n} 天", "{n} 日", "{n}일"],
    "prov.duration": ["{days} d {hours} h {minutes} min", "{days} d {hours} h {minutes} min", "{days} j {hours} h {minutes} min", "{days} g {hours} h {minutes} min", "{days} d {hours} h {minutes} min", "{days} 天 {hours} 小时 {minutes} 分钟", "{days} 日 {hours} 時間 {minutes} 分", "{days}일 {hours}시간 {minutes}분"],
    "prov.group.machine": ["Fabricante y firmware", "Manufacturer and firmware", "Fabricant et micrologiciel", "Produttore e firmware", "Fabricante e firmware", "制造商与固件", "メーカーとファームウェア", "제조사 및 펌웨어"],
    "prov.group.age": ["Edad e instalación", "Age and install", "Âge et installation", "Età e installazione", "Idade e instalação", "使用年限与安装", "経年とインストール", "사용 기간 및 설치"],
    "prov.group.usage": ["Horas de uso", "Usage hours", "Heures d’utilisation", "Ore di utilizzo", "Horas de utilização", "使用时长", "使用時間", "사용 시간"],
    "prov.group.battery": ["Batería", "Battery", "Batterie", "Batteria", "Bateria", "电池", "バッテリー", "배터리"],
    "prov.conf.hardware": ["Reportado por el hardware", "Hardware-reported", "Rapporté par le matériel", "Riportato dall’hardware", "Reportado pelo hardware", "硬件报告", "ハードウェア報告値", "하드웨어 보고값"],
    "prov.conf.kernel": ["Estimación del kernel/SO", "Kernel/OS estimate", "Estimation du noyau/OS", "Stima del kernel/SO", "Estimativa do kernel/SO", "内核/系统估计", "カーネル/OS の推定", "커널/OS 추정"],
    "prov.conf.not_exposed": ["No expuesto", "Not exposed", "Non exposé", "Non esposto", "Não exposto", "未公开", "非公開", "노출되지 않음"],
    "prov.f.sys_vendor": ["Fabricante del equipo", "System manufacturer", "Fabricant du système", "Produttore del sistema", "Fabricante do sistema", "系统制造商", "システムメーカー", "시스템 제조사"],
    "prov.f.product_name": ["Modelo", "Product name", "Nom du produit", "Nome prodotto", "Nome do produto", "产品名称", "製品名", "제품명"],
    "prov.f.product_family": ["Familia", "Product family", "Famille de produits", "Famiglia di prodotti", "Família do produto", "产品系列", "製品ファミリー", "제품군"],
    "prov.f.board_vendor": ["Fabricante de la placa", "Board manufacturer", "Fabricant de la carte mère", "Produttore della scheda madre", "Fabricante da placa", "主板制造商", "マザーボードメーカー", "메인보드 제조사"],
    "prov.f.board_name": ["Placa base", "Board name", "Carte mère", "Scheda madre", "Placa-mãe", "主板型号", "マザーボード名", "메인보드 이름"],
    "prov.f.bios_vendor": ["Fabricante de la BIOS", "BIOS vendor", "Éditeur du BIOS", "Fornitore BIOS", "Fornecedor da BIOS", "BIOS 厂商", "BIOS ベンダー", "BIOS 제조사"],
    "prov.f.bios_version": ["Versión de la BIOS", "BIOS version", "Version du BIOS", "Versione BIOS", "Versão da BIOS", "BIOS 版本", "BIOS バージョン", "BIOS 버전"],
    "prov.f.bios_date": ["Fecha de la BIOS", "BIOS date", "Date du BIOS", "Data BIOS", "Data da BIOS", "BIOS 日期", "BIOS 日付", "BIOS 날짜"],
    "prov.f.serial": ["Número de serie", "Serial number", "Numéro de série", "Numero di serie", "Número de série", "序列号", "シリアル番号", "일련번호"],
    "prov.f.first_power_on": ["Primer encendido del equipo", "First power-on of the machine", "Première mise sous tension", "Prima accensione", "Primeira ligação do equipamento", "首次开机", "初回電源投入", "최초 전원 켜짐"],
    "prov.f.os_install_estimate": ["Instalación del sistema (estimada)", "OS install (estimate)", "Installation du système (estimation)", "Installazione del sistema (stima)", "Instalação do sistema (estimativa)", "系统安装（估计）", "OS インストール（推定）", "OS 설치(추정)"],
    "prov.f.root_birth": ["Creación del sistema de archivos raíz", "Root filesystem created", "Création du système de fichiers racine", "Creazione del file system root", "Criação do sistema de ficheiros raiz", "根文件系统创建时间", "ルートファイルシステム作成", "루트 파일 시스템 생성"],
    "prov.f.machine_id": ["Primer arranque (machine-id)", "First boot (machine-id)", "Premier démarrage (machine-id)", "Primo avvio (machine-id)", "Primeiro arranque (machine-id)", "首次启动（machine-id）", "初回起動（machine-id）", "첫 부팅(machine-id)"],
    "prov.f.installer_log": ["Registro del instalador", "Installer log", "Journal de l’installateur", "Log dell’installer", "Registo do instalador", "安装程序日志", "インストーラーログ", "설치 프로그램 로그"],
    "prov.f.pkg_log_first": ["Entrada más antigua del gestor de paquetes", "Oldest package manager entry", "Plus ancienne entrée du gestionnaire de paquets", "Voce più vecchia del gestore pacchetti", "Entrada mais antiga do gestor de pacotes", "包管理器最早记录", "パッケージマネージャー最古の記録", "패키지 관리자 최초 기록"],
    "prov.f.uptime": ["Tiempo desde el arranque", "Uptime since boot", "Durée depuis le démarrage", "Tempo dall’avvio", "Tempo desde o arranque", "本次开机时长", "起動からの稼働時間", "부팅 후 가동 시간"],
    "prov.f.boot_count": ["Arranques registrados", "Logged boots", "Démarrages enregistrés", "Avvii registrati", "Arranques registados", "已记录的启动次数", "記録された起動回数", "기록된 부팅 횟수"],
    "prov.f.first_boot_logged": ["Arranque más antiguo registrado", "Oldest logged boot", "Plus ancien démarrage enregistré", "Avvio registrato più vecchio", "Arranque registado mais antigo", "最早记录的启动", "記録上最古の起動", "기록된 가장 오래된 부팅"],
    "prov.f.cpu_hours": ["Horas de vida de la CPU", "CPU lifetime hours", "Heures de vie du CPU", "Ore di vita della CPU", "Horas de vida da CPU", "CPU 累计运行时长", "CPU の累積稼働時間", "CPU 누적 사용 시간"],
    "prov.f.gpu_hours": ["Horas de vida de la GPU", "GPU lifetime hours", "Heures de vie du GPU", "Ore di vita della GPU", "Horas de vida da GPU", "GPU 累计运行时长", "GPU の累積稼働時間", "GPU 누적 사용 시간"],
    "prov.f.disk_hours": ["Horas encendido · {dev}", "Power-on hours · {dev}", "Heures sous tension · {dev}", "Ore di accensione · {dev}", "Horas ligado · {dev}", "通电时间 · {dev}", "通電時間 · {dev}", "사용 시간 · {dev}"],
    "prov.f.disk_cycles": ["Ciclos de encendido · {dev}", "Power cycles · {dev}", "Cycles d’allumage · {dev}", "Cicli di accensione · {dev}", "Ciclos de arranque · {dev}", "通电次数 · {dev}", "電源投入回数 · {dev}", "전원 켠 횟수 · {dev}"],
    "prov.f.battery": ["Batería", "Battery", "Batterie", "Batteria", "Bateria", "电池", "バッテリー", "배터리"],
    "prov.f.battery_manufacturer": ["Fabricante de la batería", "Battery manufacturer", "Fabricant de la batterie", "Produttore batteria", "Fabricante da bateria", "电池制造商", "バッテリーメーカー", "배터리 제조사"],
    "prov.f.battery_model": ["Modelo de batería", "Battery model", "Modèle de batterie", "Modello batteria", "Modelo da bateria", "电池型号", "バッテリーモデル", "배터리 모델"],
    "prov.f.battery_technology": ["Química", "Chemistry", "Chimie", "Chimica", "Química", "化学类型", "化学組成", "화학 조성"],
    "prov.f.battery_cycles": ["Ciclos de carga", "Charge cycles", "Cycles de charge", "Cicli di carica", "Ciclos de carga", "充电循环次数", "充放電サイクル", "충전 사이클"],
    "prov.f.battery_energy_design": ["Capacidad de diseño", "Design capacity", "Capacité nominale", "Capacità di progetto", "Capacidade de projeto", "设计容量", "設計容量", "설계 용량"],
    "prov.f.battery_energy_full": ["Capacidad a plena carga", "Full-charge capacity", "Capacité à pleine charge", "Capacità a piena carica", "Capacidade com carga completa", "满充容量", "満充電容量", "완충 용량"],
    "prov.f.battery_health": ["Salud (actual / diseño)", "Health (full / design)", "Santé (pleine / nominale)", "Salute (piena / progetto)", "Saúde (completa / projeto)", "健康度（满充 / 设计）", "健全性（満充電 / 設計）", "상태(완충 / 설계)"],
    "prov.f.battery_manufacture_date": ["Fecha de fabricación de la batería", "Battery manufacture date", "Date de fabrication de la batterie", "Data di produzione batteria", "Data de fabrico da bateria", "电池生产日期", "バッテリー製造日", "배터리 제조일"],
    "prov.note.needs_root": ["Requiere root; no se lee.", "Needs root; not read.", "Nécessite root ; non lu.", "Richiede root; non letto.", "Requer root; não é lido.", "需要 root；未读取。", "root が必要なため読み取りません。", "root 권한 필요, 읽지 않음."],
    "prov.note.no_interface": ["Linux no expone un contador de horas de vida para esta pieza.", "Linux exposes no lifetime-hours counter for this part.", "Linux n’expose aucun compteur d’heures de vie pour ce composant.", "Linux non espone un contatore di ore di vita per questo componente.", "O Linux não expõe um contador de horas de vida para esta peça.", "Linux 未提供此部件的累计时长计数。", "Linux はこの部品の累積時間カウンターを公開していません。", "Linux는 이 부품의 누적 시간 카운터를 제공하지 않습니다."],
    "prov.note.use_hints": ["Ningún portátil expone esta fecha. Usa las horas del disco y las fechas de instalación como pistas.", "No laptop exposes this date. Use disk hours and install dates as hints.", "Aucun portable n’expose cette date. Utilisez les heures du disque et les dates d’installation comme indices.", "Nessun portatile espone questa data. Usa le ore del disco e le date di installazione come indizi.", "Nenhum portátil expõe esta data. Use as horas do disco e as datas de instalação como pistas.", "笔记本不会公开此日期。请参考磁盘时长和安装日期。", "この日付を公開するノート PC はありません。ディスク時間とインストール日を手がかりにしてください。", "이 날짜를 제공하는 노트북은 없습니다. 디스크 시간과 설치 날짜를 단서로 사용하세요."],
    "prov.note.earliest": ["La más antigua de las señales siguientes.", "Earliest of the signals below.", "La plus ancienne des indications ci-dessous.", "Il più vecchio dei segnali seguenti.", "O mais antigo dos sinais seguintes.", "以下线索中最早的一个。", "以下の手がかりのうち最も古いもの。", "아래 단서 중 가장 오래된 값."],
    "prov.note.log_lower_bound": ["Los registros pueden rotarse o borrarse: es un mínimo.", "Logs can be rotated or cleared: this is a lower bound.", "Les journaux peuvent être tournés ou effacés : c’est un minimum.", "I log possono essere ruotati o cancellati: è un minimo.", "Os registos podem ser rodados ou apagados: é um mínimo.", "日志可能被轮转或清除：这只是下限。", "ログはローテーションや削除されることがあるため下限値です。", "로그는 순환되거나 지워질 수 있어 최솟값입니다."],
    "prov.note.deployment": ["En sistemas por imagen (ostree) es el último despliegue, no la instalación.", "On image-based systems (ostree) this is the last deployment, not the install.", "Sur les systèmes à image (ostree), c’est le dernier déploiement, pas l’installation.", "Sui sistemi a immagine (ostree) è l’ultimo deployment, non l’installazione.", "Em sistemas por imagem (ostree) é a última implementação, não a instalação.", "在基于镜像的系统（ostree）上，这是最近一次部署而非安装时间。", "イメージベースのシステム（ostree）では最後のデプロイであり、インストール日ではありません。", "이미지 기반 시스템(ostree)에서는 설치가 아니라 마지막 배포 시점입니다."],
    "prov.note.bios_changes": ["Cambia al actualizar la BIOS.", "Changes when the BIOS is updated.", "Change lors d’une mise à jour du BIOS.", "Cambia quando si aggiorna il BIOS.", "Muda ao atualizar a BIOS.", "更新 BIOS 后会改变。", "BIOS を更新すると変わります。", "BIOS를 업데이트하면 바뀝니다."],
    "prov.note.smart_cache": ["De la caché SMART (última lectura en la app).", "From the SMART cache (last read in the app).", "Du cache SMART (dernière lecture dans l’app).", "Dalla cache SMART (ultima lettura nell’app).", "Da cache SMART (última leitura na app).", "来自 SMART 缓存（应用中最后一次读取）。", "SMART キャッシュより（アプリでの最終読み取り）。", "SMART 캐시(앱에서 마지막으로 읽은 값)."],
    "prov.note.not_in_cache": ["Sin datos: lee SMART en el panel de discos de la app (pide contraseña).", "No data: read SMART in the app’s disk panel (asks for a password).", "Pas de données : lisez SMART dans le panneau disques de l’app (mot de passe demandé).", "Nessun dato: leggi SMART nel pannello dischi dell’app (chiede la password).", "Sem dados: leia SMART no painel de discos da app (pede palavra-passe).", "无数据：请在应用的磁盘面板读取 SMART（需要密码）。", "データなし：アプリのディスクパネルで SMART を読み取ってください（パスワードが必要）。", "데이터 없음: 앱의 디스크 패널에서 SMART를 읽으세요(비밀번호 필요)."],
    "prov.note.journal_no_access": ["El diario del sistema no es legible sin root (grupo systemd-journal).", "The system journal is not readable without root (systemd-journal group).", "Le journal système n’est pas lisible sans root (groupe systemd-journal).", "Il journal di sistema non è leggibile senza root (gruppo systemd-journal).", "O diário do sistema não é legível sem root (grupo systemd-journal).", "系统日志在无 root 时不可读（systemd-journal 组）。", "システムジャーナルは root なしでは読めません（systemd-journal グループ）。", "시스템 저널은 root 없이 읽을 수 없습니다(systemd-journal 그룹)."],
    "prov.note.journal_retained": ["Solo cuenta lo que aún guarda el diario.", "Only counts what the journal still keeps.", "Ne compte que ce que le journal conserve encore.", "Conta solo ciò che il journal conserva ancora.", "Só conta o que o diário ainda guarda.", "仅统计日志仍保留的记录。", "ジャーナルに残っている分のみを数えます。", "저널에 남아 있는 기록만 셉니다."],
    "prov.note.may_be_unreported": ["0 puede significar que el firmware no lo reporta.", "0 can mean the firmware does not report it.", "0 peut signifier que le micrologiciel ne le rapporte pas.", "0 può significare che il firmware non lo riporta.", "0 pode significar que o firmware não o reporta.", "0 可能表示固件未报告。", "0 はファームウェアが報告していない可能性があります。", "0은 펌웨어가 보고하지 않는다는 뜻일 수 있습니다."],
    "prov.note.absent": ["No hay en este equipo.", "Not present on this machine.", "Absent sur cette machine.", "Non presente su questo computer.", "Não existe neste equipamento.", "本机不存在。", "このマシンにはありません。", "이 기기에 없습니다."],
    "prov.stale": ["OBSOLETO (>24 h)", "STALE (>24 h)", "PÉRIMÉ (>24 h)", "OBSOLETO (>24 h)", "DESATUALIZADO (>24 h)", "已过期（>24 小时）", "古いデータ（24時間超）", "오래됨 (24시간 초과)"]
  };
  /* WORDS:END */
  const TEXT = Object.fromEntries(Object.entries(WORDS).map(([key, values]) =>
    [key, Object.fromEntries(LANGS.map((lang, i) => [lang, values[i]]))]));
  const GROUPS = ['machine', 'age', 'usage', 'battery'];
  const CONF = ['hardware', 'kernel', 'not_exposed'];

  function text(key, translate, vars) {
    const value = typeof translate === 'function' ? translate(key, vars) : null;
    const base = value && value !== key ? value : (TEXT[key] ? TEXT[key].en : key);
    return base.replace(/\{(\w+)\}/g, (match, name) => (vars && vars[name] != null ? vars[name] : match));
  }

  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const pad = (n) => String(n).padStart(2, '0');
  const group3 = (n) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  function formatValue(f, translate) {
    const v = f.value;
    if (v == null || (f.kind !== 'text' && !finite(v))) return '—';
    switch (f.kind) {
      case 'date': {
        const d = new Date(v * 1000);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      }
      case 'hours': return `${group3(v)} h`;
      case 'count': return group3(v);
      case 'seconds': return text('prov.duration', translate, {
        days: Math.floor(v / 86400), hours: Math.floor(v / 3600) % 24, minutes: Math.floor(v / 60) % 60 });
      case 'wh': return `${v} Wh`;
      case 'mah': return `${v} mAh`;
      case 'percent': return `${v} %`;
      default: return String(v);
    }
  }

  function ago(seconds, translate) {
    const s = Math.max(0, finite(seconds) ? seconds : 0);
    const x = s < 3600 ? text('prov.age_min', translate, { n: Math.max(1, Math.floor(s / 60)) })
      : s < 86400 ? text('prov.age_h', translate, { n: Math.floor(s / 3600) })
        : text('prov.age_d', translate, { n: Math.floor(s / 86400) });
    return text('prov.ago', translate, { x });
  }

  function viewModel(snapshot, translate = root && root.t) {
    const prov = snapshot && snapshot.provenance;
    const fields = prov && Array.isArray(prov.fields) ? prov.fields.filter((f) => f && typeof f === 'object') : null;
    if (!fields) return { empty: true, groups: [] };
    const groups = GROUPS.map((id) => ({
      id,
      label: text('prov.group.' + id, translate),
      rows: fields.filter((f) => f.group === id).map((f) => {
        const confidence = CONF.includes(f.confidence) && f.value != null ? f.confidence : 'not_exposed';
        const labelText = text('prov.f.' + f.id, translate, { dev: f.device || '?' });
        const note = typeof f.note === 'string' && TEXT['prov.note.' + f.note] ? text('prov.note.' + f.note, translate) : '';
        return {
          id: String(f.id), device: f.device || null, label: labelText,
          value: formatValue(f, translate), confidence, confLabel: text('prov.conf.' + confidence, translate),
          source: typeof f.source === 'string' ? f.source : '', note,
          ago: f.value != null && finite(f.age_s) ? ago(f.age_s, translate) : '',
          stale: f.value != null && f.stale === true,
        };
      }),
    })).filter((g) => g.rows.length);
    return { empty: false, groups };
  }

  function render(snapshot, translate = root && root.t) {
    const esc = (root && root.RogUiUtils ? root.RogUiUtils : require('./ui-utils.js')).escapeHtml;
    const vm = viewModel(snapshot, translate);
    if (vm.empty) return `<p class="dim">${esc(text('prov.conf.not_exposed', translate))}</p>`;
    return vm.groups.map((g) => `<h4 class="sysinfo-group">${esc(g.label)}</h4><dl class="sysinfo-list">` +
      g.rows.map((r) => `<div class="sysinfo-row" data-prov="${esc(r.id)}" data-conf="${r.confidence}">` +
        `<dt>${esc(r.label)}</dt><dd><span class="sysinfo-value">${esc(r.value)}</span>` +
        `<small class="sysinfo-conf">${esc(r.confLabel)}${r.ago ? ' · ' + esc(r.ago) : ''}` +
        `${r.stale ? ` <span class="sysinfo-stale">${esc(text('prov.stale', translate))}</span>` : ''}</small>` +
        (r.note ? `<small>${esc(r.note)}</small>` : '') +
        (r.source ? `<small class="sysinfo-source">${esc(text('prov.source', translate, { source: r.source }))}</small>` : '') +
        '</dd></div>').join('') + '</dl>').join('');
  }

  /* ---- Modal (same pattern as gpu-info.js) ---- */
  let initialized = false, modal = null, latest = null, returnFocus = null;
  function refresh() {
    if (!modal) return;
    modal.querySelector('#sysinfo-title').textContent = text('prov.title', root.t);
    modal.querySelector('#sysinfo-intro').textContent = text('prov.intro', root.t);
    modal.querySelector('#sysinfo-body').innerHTML = render(latest);
    modal.querySelector('#sysinfo-close').textContent = text('prov.close', root.t);
  }
  function build() {
    if (modal) return;
    modal = document.createElement('div');
    modal.id = 'sysinfo-modal'; modal.className = 'modal hidden';
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-labelledby', 'sysinfo-title');
    modal.innerHTML = '<div class="modal-card sysinfo-card"><h3 id="sysinfo-title"></h3><p class="sub" id="sysinfo-intro"></p>' +
      '<div id="sysinfo-body"></div><button class="ghost modal-close" type="button" id="sysinfo-close"></button></div>';
    document.body.appendChild(modal);
    modal.querySelector('#sysinfo-close').addEventListener('click', close);
    modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  }
  function open(trigger) {
    init(); build();
    if (modal.classList.contains('hidden')) returnFocus = trigger || document.activeElement;
    modal.classList.remove('hidden'); refresh();
    // focus Close without scrolling the card to its end: the dialog opens at its first row
    modal.querySelector('#sysinfo-close').focus({ preventScroll: true });
  }
  function close() {
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
  }
  function init() {
    if (initialized || !root || typeof document === 'undefined') return;
    initialized = true;
    if (root.rog && typeof root.rog.onStats === 'function') root.rog.onStats((stats) => {
      latest = stats;
      if (modal && !modal.classList.contains('hidden')) refresh();
    });
    if (root.i18n && typeof root.i18n.onChange === 'function') root.i18n.onChange(refresh);
    const btn = document.getElementById('sysinfo-btn');
    if (btn && btn.addEventListener) btn.addEventListener('click', () => open(btn));
    document.addEventListener('keydown', (event) => {
      if (!modal || modal.classList.contains('hidden')) return;
      if (event.key === 'Escape') close();
      if (event.key === 'Tab') { event.preventDefault(); modal.querySelector('#sysinfo-close').focus(); }
    });
  }

  if (root && root.i18n && typeof root.i18n.register === 'function') root.i18n.register(TEXT);
  const api = { viewModel, render, formatValue, init, open, close };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogSysInfo = api;
  if (root && typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }
})(typeof window !== 'undefined' ? window : null);
