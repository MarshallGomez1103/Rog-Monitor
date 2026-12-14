'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const file = path.join(__dirname, '../renderer/process-action-view.js');
const V = require(file);
test('confirmación confiable sustituye identidad y normaliza idioma sin aceptar claves heredadas', () => {
  for (const lang of ['es','en','fr','it','pt','zh','ja','ko']) {
    const text = V.text('confirm.kill_proc', lang, {name:'editor',pid:321});
    assert.ok(text.includes('editor') && text.includes('321') && text.includes('SIGTERM'));
    assert.ok(!text.includes('{name}'));
  }
  assert.equal(V.text('common.cancel','fr-FR'), 'Annuler');
  assert.equal(V.text('common.cancel','constructor'), 'Cancel');
  assert.equal(V.text('__proto__','en'), '');
});
test('resultados cancelados silenciosos y códigos estables producen mensajes localizados', () => {
  assert.equal(V.notice({ok:false,reason_code:'cancelled'}, 'x'), null);
  assert.deepEqual(V.notice({ok:true}, 'x'), {key:'proc.kill_sent',vars:{name:'x'},kind:'ok'});
  for (const code of ['invalid_pid','action_unavailable','owner_unavailable','action_in_progress','process_unavailable','not_owner','confirmation_failed','process_changed','permission_denied','signal_failed','future']) {
    const notice=V.notice({ok:false,reason_code:code},'x');
    assert.ok(notice.key.startsWith('process.action.'));
    for(const lang of ['es','en','fr','it','pt','zh','ja','ko']) assert.ok(V.text(notice.key,lang));
  }
});
test('UMD registra todas las traducciones y solicitud usa IPC una vez sin diálogo renderer', async () => {
  const registered={},calls=[];
  const window={i18n:{register:map=>Object.assign(registered,map)},t:key=>key,toast:(...args)=>calls.push(args),rog:{killProcess:async pid=>{calls.push(pid);return{ok:false,reason_code:'cancelled'};}}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{window},{filename:file});
  await window.RogProcessActionView.request('321','editor');
  assert.deepEqual(calls,['321']);
  window.rog.killProcess=async()=>({ok:false,reason_code:'not_owner'});
  await window.RogProcessActionView.request(321,'editor');
  assert.equal(calls[1][0],'process.action.not_owner');
  window.rog.killProcess=async()=>{throw Error('private host path');};
  assert.equal((await window.RogProcessActionView.request(321,'editor')).reason_code,'action_unavailable');
  assert.ok(!JSON.stringify(calls).includes('private'));
  for(const messages of Object.values(registered)) assert.deepEqual(Object.keys(messages).sort(),['en','es','fr','it','ja','ko','pt','zh']);
});
