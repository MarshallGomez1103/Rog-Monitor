/* Confirmación de procesos y mensajes compartidos entre los dos contextos. */
(function (root) {
  'use strict';
  const messages = {
    'confirm.kill_proc': { es: '¿Cerrar el proceso "{name}" (PID {pid})?\n\nSe le pedirá terminar de forma ordenada (SIGTERM). Si es una app, perderás lo que no hayas guardado en ella.', en: 'Close the process "{name}" (PID {pid})?\n\nIt will be asked to terminate gracefully (SIGTERM). If it is an app, you will lose anything unsaved in it.', fr: 'Fermer le processus « {name} » (PID {pid}) ?\n\nIl recevra une demande d\'arrêt propre (SIGTERM). Si c\'est une appli, vous perdrez tout ce qui n\'y est pas enregistré.', it: 'Chiudere il processo "{name}" (PID {pid})?\n\nGli verrà chiesto di terminare in modo ordinato (SIGTERM). Se è un\'app, perderai ciò che non hai salvato.', pt: 'Fechar o processo "{name}" (PID {pid})?\n\nSerá pedido para terminar de forma ordenada (SIGTERM). Se for uma app, perderás o que não tiveres guardado nela.', zh: '关闭进程“{name}”（PID {pid}）？\n\n将请求其正常终止（SIGTERM）。如果是应用程序，您将丢失其中未保存的内容。', ja: 'プロセス「{name}」（PID {pid}）を終了しますか？\n\n正常終了（SIGTERM）が要求されます。アプリの場合、保存していない内容が失われます。', ko: '프로세스 "{name}"(PID {pid})을(를) 종료하시겠습니까?\n\n정상 종료(SIGTERM)를 요청합니다. 앱인 경우 저장하지 않은 내용을 잃게 됩니다.' },
    'common.ok':             { es: 'Aceptar', en: 'OK', fr: 'OK', it: 'OK', pt: 'OK', zh: '确定', ja: 'OK', ko: '확인' },
    'common.cancel':         { es: 'Cancelar', en: 'Cancel', fr: 'Annuler', it: 'Annulla', pt: 'Cancelar', zh: '取消', ja: 'キャンセル', ko: '취소' },
    'process.action.not_owner': {es:'El proceso no pertenece a esta cuenta.',en:'The process does not belong to this account.',fr:'Le processus ne relève pas de ce compte.',it:'Il processo non appartiene a questo account.',pt:'O processo não pertence a esta conta.',zh:'该进程不属于此账户。',ja:'このアカウントのプロセスではありません。',ko:'이 계정에 속한 프로세스가 아닙니다.'},
    'process.action.changed': {es:'El proceso cambió durante la confirmación. Vuelve a seleccionarlo.',en:'The process changed during confirmation. Select it again.',fr:'Le processus a changé pendant la confirmation. Sélectionnez-le à nouveau.',it:'Il processo è cambiato durante la conferma. Selezionalo di nuovo.',pt:'O processo mudou durante a confirmação. Selecione-o novamente.',zh:'确认期间进程已更改，请重新选择。',ja:'確認中にプロセスが変更されました。再選択してください。',ko:'확인 중 프로세스가 변경되었습니다. 다시 선택하세요.'},
    'process.action.unavailable': {es:'El proceso ya no está disponible o no se puede verificar su identidad.',en:'The process is no longer available or its identity cannot be verified.',fr:'Le processus est indisponible ou son identité ne peut pas être vérifiée.',it:'Il processo non è disponibile o non è possibile verificarne l’identità.',pt:'O processo está indisponível ou sua identidade não pode ser verificada.',zh:'进程已不可用或无法验证其身份。',ja:'プロセスが存在しないか、識別情報を確認できません。',ko:'프로세스를 사용할 수 없거나 신원을 확인할 수 없습니다.'},
    'process.action.pending': {es:'Ya hay una confirmación abierta para este proceso.',en:'A confirmation is already open for this process.',fr:'Une confirmation est déjà ouverte pour ce processus.',it:'È già aperta una conferma per questo processo.',pt:'Já há uma confirmação aberta para este processo.',zh:'此进程已有待处理的确认。',ja:'このプロセスの確認は既に開いています。',ko:'이 프로세스의 확인 창이 이미 열려 있습니다.'},
    'process.action.failed': {es:'No se pudo solicitar el cierre del proceso.',en:'The process termination request failed.',fr:'La demande d’arrêt du processus a échoué.',it:'La richiesta di chiusura del processo non è riuscita.',pt:'Não foi possível solicitar o encerramento do processo.',zh:'请求终止进程失败。',ja:'プロセスの終了を要求できませんでした。',ko:'프로세스 종료를 요청하지 못했습니다.'},
  };
  function text(key, lang, vars = {}) {
    if (!Object.hasOwn(messages, key)) return '';
    const code = typeof lang === 'string' ? lang.toLowerCase().split(/[-_]/)[0] : 'en';
    const translations = messages[key];
    const value = Object.hasOwn(translations, code) ? translations[code] : translations.en;
    return value.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(vars, name) ? String(vars[name]) : match);
  }
  function notice(result) {
    // a closed process leaves the list by itself: only a failure needs words
    if (result?.ok || result?.reason_code === 'cancelled') return null;
    const suffix = {
      not_owner:'not_owner', permission_denied:'not_owner', process_changed:'changed',
      invalid_pid:'unavailable', process_unavailable:'unavailable', owner_unavailable:'unavailable',
      action_in_progress:'pending',
    };
    const code = Object.hasOwn(suffix, result?.reason_code) ? suffix[result.reason_code] : 'failed';
    return {key:'process.action.' + code, vars:{}, kind:'err'};
  }
  async function request(pid, name) {
    let result;
    try { result = await root.rog.killProcess(pid); }
    catch (_) { result = {ok:false, reason_code:'action_unavailable'}; }
    const message = notice(result);
    if (message) root.toast(root.t(message.key, message.vars), message.kind);
    return result;
  }
  if (root?.i18n) root.i18n.register(messages);
  const api = {text, notice, request};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.RogProcessActionView = api;
})(typeof window !== 'undefined' ? window : null);
