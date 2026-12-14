'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { terminateProcess } = require('../process-actions');
const { text } = require('../renderer/process-action-view');
test('IPC real exige confirmación main con Cancelar por defecto y revalida antes de señalar', async () => {
  const source=fs.readFileSync(path.join(__dirname,'../main.js'),'utf8');
  const start=source.indexOf("ipcMain.handle('kill-process',");
  const end=source.indexOf("\nipcMain.handle('export-events'",start);
  let handler, accepted=1, dialogs=0, reads=0;
  const sent=[];
  vm.runInNewContext(source.slice(start,end),{
    ipcMain:{handle:(_key,fn)=>{handler=fn;}}, terminateProcess,
    process:{getuid:()=>1000,kill:(pid,signal)=>sent.push([pid,signal])},win:null,
    readProcessIdentity:pid=>{reads++;return{pid,name:'editor',exe:'/usr/bin/editor',uids:[1000,1000,1000,1000],starttime:'99'};},
    readAppConfig:()=>({lang:'auto'}),app:{getLocale:()=> 'es-CO'},processActionText:text,
    dialog:{showMessageBox:async(_win,options)=>{
      dialogs++; assert.equal(options.defaultId,1); assert.equal(options.cancelId,1);
      assert.match(options.message,/editor/); assert.match(options.message,/SIGTERM/);
      assert.deepEqual(Array.from(options.buttons),['Aceptar','Cancelar']);return{response:accepted};
    }}
  });
  assert.equal((await handler({},'321')).reason_code,'cancelled');
  assert.equal(reads,1);assert.deepEqual(sent,[]);
  accepted=0;assert.equal((await handler({},321)).ok,true);
  assert.equal(reads,3);assert.equal(dialogs,2);assert.deepEqual(sent,[[321,'SIGTERM']]);
  assert.equal((await handler({},'321garbage')).reason_code,'invalid_pid');
  assert.equal(dialogs,2);
});
