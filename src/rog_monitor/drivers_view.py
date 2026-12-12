"""Driver inventory and platform profile presentation for the terminal; no hardware access."""

LANGS = ('es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko')

_WORDS = {
    'drivers.title': ('Drivers', 'Drivers', 'Pilotes', 'Driver', 'Drivers', '驱动程序', 'ドライバー', '드라이버'),
    'drivers.loading': ('Leyendo el inventario de drivers…', 'Reading the driver inventory…',
                        'Lecture de l’inventaire des pilotes…', 'Lettura dell’inventario dei driver…',
                        'A ler o inventário de drivers…', '正在读取驱动清单…', 'ドライバー一覧を読み込み中…',
                        '드라이버 목록을 읽는 중…'),
    'drivers.distro': ('Distribución', 'Distribution', 'Distribution', 'Distribuzione', 'Distribuição',
                       '发行版', 'ディストリビューション', '배포판'),
    'drivers.kernel': ('Kernel', 'Kernel', 'Noyau', 'Kernel', 'Kernel', '内核', 'カーネル', '커널'),
    'drivers.update': ('Actualizar (copiar y ejecutar tú)', 'Update (copy and run it yourself)',
                       'Mettre à jour (copiez et lancez-le vous-même)', 'Aggiorna (copia ed eseguilo tu)',
                       'Atualizar (copie e execute você)', '更新（复制后自行运行）', '更新（コピーして自分で実行）',
                       '업데이트(복사해서 직접 실행)'),
    'drivers.no_command': ('Usa el actualizador de tu distribución', 'Use your distribution’s updater',
                           'Utilisez l’outil de mise à jour de votre distribution',
                           'Usa lo strumento di aggiornamento della tua distribuzione',
                           'Use o atualizador da sua distribuição', '请使用发行版自带的更新工具',
                           'ディストリビューションの更新ツールを使ってください', '배포판의 업데이트 도구를 사용하세요'),
    'drivers.asus': ('Piezas ASUS', 'ASUS pieces', 'Éléments ASUS', 'Componenti ASUS', 'Peças ASUS',
                     'ASUS 组件', 'ASUS の構成要素', 'ASUS 구성 요소'),
    'drivers.mesa': ('Mesa (paquete)', 'Mesa (package)', 'Mesa (paquet)', 'Mesa (pacchetto)', 'Mesa (pacote)',
                     'Mesa（软件包）', 'Mesa（パッケージ）', 'Mesa(패키지)'),
    'drivers.firmware': ('firmware', 'firmware', 'micrologiciel', 'firmware', 'firmware', '固件',
                         'ファームウェア', '펌웨어'),
    'drivers.userspace': ('espacio de usuario', 'user space', 'espace utilisateur', 'spazio utente',
                          'espaço do utilizador', '用户空间', 'ユーザー空間', '사용자 공간'),
    'drivers.no_driver_bound': ('sin driver', 'no driver', 'aucun pilote', 'nessun driver', 'sem driver',
                                '无驱动', 'ドライバーなし', '드라이버 없음'),
    'drivers.unknown': ('desconocido', 'unknown', 'inconnu', 'sconosciuto', 'desconhecido', '未知', '不明',
                        '알 수 없음'),
    'drivers.installed': ('instalado', 'installed', 'installé', 'installato', 'instalado', '已安装',
                          'インストール済み', '설치됨'),
    'drivers.not_installed': ('no instalado', 'not installed', 'non installé', 'non installato',
                              'não instalado', '未安装', '未インストール', '설치 안 됨'),
    'drivers.loaded': ('cargado', 'loaded', 'chargé', 'caricato', 'carregado', '已加载', '読み込み済み', '로드됨'),
    'drivers.not_loaded': ('no cargado', 'not loaded', 'non chargé', 'non caricato', 'não carregado',
                           '未加载', '未読み込み', '로드 안 됨'),
    'drivers.status_consistent': ('coherente', 'consistent', 'cohérent', 'coerente', 'coerente', '一致',
                                  '整合', '일치'),
    'drivers.status_outdated': ('desactualizado', 'outdated', 'obsolète', 'obsoleto', 'desatualizado',
                                '已过时', '古い', '오래됨'),
    'drivers.status_unchecked': ('sin comprobar (requiere red)', 'not checked (needs network)',
                                 'non vérifié (réseau requis)', 'non verificato (serve la rete)',
                                 'não verificado (requer rede)', '未检查（需要联网）', '未確認（ネットワークが必要）',
                                 '확인 안 됨(네트워크 필요)'),
    'drivers.status_no_driver': ('sin driver enlazado', 'no driver bound', 'aucun pilote lié',
                                 'nessun driver associato', 'sem driver associado', '未绑定驱动',
                                 'ドライバー未割り当て', '연결된 드라이버 없음'),
    'drivers.reason_nvidia_mismatch': ('el módulo del kernel y la librería NVIDIA no coinciden: reinicia tras actualizar',
                                       'NVIDIA kernel module and library differ: reboot after the update',
                                       'le module noyau et la bibliothèque NVIDIA diffèrent : redémarrez après la mise à jour',
                                       'modulo kernel e libreria NVIDIA diversi: riavvia dopo l’aggiornamento',
                                       'o módulo do kernel e a biblioteca NVIDIA diferem: reinicie após atualizar',
                                       'NVIDIA 内核模块与用户库版本不一致：更新后请重启',
                                       'NVIDIA のカーネルモジュールとライブラリが不一致：更新後に再起動してください',
                                       'NVIDIA 커널 모듈과 라이브러리가 다릅니다: 업데이트 후 재부팅하세요'),
    'drivers.reason_kernel_modules_missing': ('faltan los módulos del kernel en uso: se actualizó, reinicia',
                                              'modules of the running kernel are gone: it was updated, reboot',
                                              'les modules du noyau actif ont disparu : il a été mis à jour, redémarrez',
                                              'mancano i moduli del kernel in uso: è stato aggiornato, riavvia',
                                              'faltam os módulos do kernel em uso: foi atualizado, reinicie',
                                              '当前内核的模块已不存在：内核已更新，请重启',
                                              '実行中カーネルのモジュールがありません：更新済みのため再起動してください',
                                              '실행 중인 커널의 모듈이 없습니다: 업데이트되었으니 재부팅하세요'),
    'drivers.note': ('Solo lectura: la app no instala nada. Los avisos de firmware faltante requieren root y no se leen.',
                     'Read-only: the app installs nothing. Missing-firmware messages need root and are not read.',
                     'Lecture seule : l’application n’installe rien. Les messages de micrologiciel manquant exigent root et ne sont pas lus.',
                     'Sola lettura: l’app non installa nulla. I messaggi di firmware mancante richiedono root e non vengono letti.',
                     'Só leitura: a app não instala nada. As mensagens de firmware em falta exigem root e não são lidas.',
                     '只读：本应用不会安装任何东西。缺失固件的提示需要 root 权限，因此不读取。',
                     '読み取り専用：アプリは何もインストールしません。ファームウェア欠落のメッセージは root が必要なため読みません。',
                     '읽기 전용: 앱은 아무것도 설치하지 않습니다. 펌웨어 누락 메시지는 root가 필요해 읽지 않습니다.'),
    'drivers.cat_gpu': ('GPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU', 'GPU'),
    'drivers.cat_wifi': ('Wi-Fi', 'Wi-Fi', 'Wi-Fi', 'Wi-Fi', 'Wi-Fi', 'Wi-Fi', 'Wi-Fi', 'Wi-Fi'),
    'drivers.cat_bluetooth': ('Bluetooth', 'Bluetooth', 'Bluetooth', 'Bluetooth', 'Bluetooth', '蓝牙',
                              'Bluetooth', '블루투스'),
    'drivers.cat_ethernet': ('Ethernet', 'Ethernet', 'Ethernet', 'Ethernet', 'Ethernet', '以太网', 'イーサネット',
                             '이더넷'),
    'drivers.cat_audio': ('Audio', 'Audio', 'Audio', 'Audio', 'Áudio', '音频', 'オーディオ', '오디오'),
    'drivers.cat_storage': ('Almacenamiento', 'Storage', 'Stockage', 'Archiviazione', 'Armazenamento', '存储',
                            'ストレージ', '저장 장치'),
    'drivers.cat_usb': ('USB', 'USB', 'USB', 'USB', 'USB', 'USB', 'USB', 'USB'),
    'drivers.cat_bridge': ('Chipset / puente', 'Chipset / bridge', 'Chipset / pont', 'Chipset / bridge',
                           'Chipset / ponte', '芯片组 / 桥接', 'チップセット / ブリッジ', '칩셋 / 브리지'),
    'drivers.cat_smbus': ('SMBus', 'SMBus', 'SMBus', 'SMBus', 'SMBus', 'SMBus', 'SMBus', 'SMBus'),
    'drivers.cat_wireless': ('Inalámbrico', 'Wireless', 'Sans fil', 'Wireless', 'Sem fios', '无线', 'ワイヤレス',
                             '무선'),
    'drivers.cat_other': ('Otro', 'Other', 'Autre', 'Altro', 'Outro', '其他', 'その他', '기타'),
    'platform_profile': ('Perfil de plataforma', 'Platform profile', 'Profil de plateforme',
                         'Profilo piattaforma', 'Perfil da plataforma', '平台配置文件', 'プラットフォームプロファイル',
                         '플랫폼 프로필'),
    'platform_profile_choices': ('opciones', 'choices', 'choix', 'opzioni', 'opções', '可选', '選択肢', '선택지'),
    'platform_profile_ro': ('solo lectura: cambiarlo requiere root y el helper privilegiado (aún no existe)',
                            'read-only: changing it needs root and the privileged helper (not available yet)',
                            'lecture seule : le changer exige root et l’assistant privilégié (pas encore disponible)',
                            'sola lettura: cambiarlo richiede root e l’helper privilegiato (non ancora disponibile)',
                            'só leitura: mudá-lo exige root e o helper privilegiado (ainda não disponível)',
                            '只读：更改需要 root 和特权助手（尚未提供）',
                            '読み取り専用：変更には root と特権ヘルパーが必要（未提供）',
                            '읽기 전용: 변경하려면 root와 권한 도우미가 필요합니다(아직 없음)'),
}

LABELS = {key: dict(zip(LANGS, values)) for key, values in _WORDS.items()}
CATEGORIES = ('gpu', 'wifi', 'bluetooth', 'ethernet', 'audio', 'storage', 'usb', 'bridge', 'smbus',
              'wireless', 'other')
STATUSES = ('consistent', 'outdated', 'unchecked', 'no_driver')
REASONS = ('nvidia_mismatch', 'kernel_modules_missing')
# Categories that get their own "update" line; the rest share the kernel's command.
_WITH_COMMAND = ('gpu', 'wifi', 'bluetooth', 'ethernet')


def _text(value):
    return value.strip() if isinstance(value, str) and value.strip() else None


def _status(entry, t):
    status = entry.get('status') if entry.get('status') in STATUSES else 'unchecked'
    text = t('drivers.status_' + status)
    if entry.get('reason_code') in REASONS:
        text += ' — ' + t('drivers.reason_' + entry['reason_code'])
    return text


def profile_label(state, t):
    """ASUS label when asus-wmi is present (or unknown); generic label + choices otherwise."""
    info = state.get('platform_profile') or {}
    current = _text(state.get('asus_profile'))
    if info.get('asus_wmi') is False and current:
        choices = [c for c in info.get('choices') or [] if _text(c)]
        suffix = f"  [{t('platform_profile_choices')}: {'/'.join(choices)}]" if choices else ''
        return t('platform_profile'), current + suffix
    return t('asus_profile'), current


def rows(state, t):
    inv = state.get('drivers')
    if not isinstance(inv, dict):
        return [('loading', t('drivers.title'), t('drivers.loading'), '')]
    unknown = t('drivers.unknown')
    out = []
    distro = inv.get('distro') or {}
    name = _text(distro.get('name')) or _text(distro.get('id')) or unknown
    manager = _text(distro.get('package_manager'))
    out.append(('distro', t('drivers.distro'), name + (f' · {manager}' if manager else ''), ''))
    kernel = inv.get('kernel') or {}
    out.append(('kernel', t('drivers.kernel'), f"{_text(kernel.get('release')) or unknown} · {_status(kernel, t)}", ''))
    out.append(('kernel_update', '  ↳ ' + t('drivers.update'), _text(kernel.get('update')) or t('drivers.no_command'), ''))
    mesa = (inv.get('mesa') or {})
    out.append(('mesa', t('drivers.mesa'), _text(mesa.get('version')) or unknown, _text(mesa.get('source')) or ''))
    for i, entry in enumerate(d for d in inv.get('drivers') or [] if isinstance(d, dict)):
        category = entry.get('category') if entry.get('category') in CATEGORIES else 'other'
        label = f"{t('drivers.cat_' + category)} · {_text(entry.get('device')) or unknown}"
        driver = _text(entry.get('driver'))
        if not driver:
            out.append((f'drv{i}', label, t('drivers.no_driver_bound'), _text(entry.get('slot')) or ''))
            continue
        parts = [f"{driver} {_text(entry.get('version')) or unknown}"]
        if _text(entry.get('userspace')):
            parts.append(f"{t('drivers.userspace')} {entry['userspace'].strip()}")
        if _text(entry.get('firmware')):
            parts.append(f"{t('drivers.firmware')} {entry['firmware'].strip()}")
        parts.append(_status(entry, t))
        out.append((f'drv{i}', label, ' · '.join(parts), _text(entry.get('slot')) or ''))
        if category in _WITH_COMMAND:
            out.append((f'drv{i}_update', '  ↳ ' + t('drivers.update'),
                        _text(entry.get('update')) or t('drivers.no_command'), ''))
    asus = inv.get('asus') or {}
    pieces = [f"asus-nb-wmi {t('drivers.loaded' if asus.get('asus_nb_wmi') else 'drivers.not_loaded')}",
              f"asus_wmi {t('drivers.loaded' if asus.get('asus_wmi') else 'drivers.not_loaded')}"]
    asusd = _text(asus.get('asusd'))
    pieces.append('asusd ' + (asusd or (t('drivers.installed') if asus.get('asusd_installed') else t('drivers.not_installed'))))
    out.append(('asus', t('drivers.asus'), ' · '.join(pieces), ''))
    if _text(asus.get('update')):
        out.append(('asus_update', '  ↳ ' + t('drivers.update'), asus['update'].strip(), ''))
    out.append(('note', t('drivers.title'), t('drivers.note'), ''))
    return out
