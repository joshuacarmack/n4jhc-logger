'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('logger', {
  getState: call('state:get'),
  getStatic: call('static:get'),
  logQso: call('qso:log'),
  updateQso: call('qso:update'),
  deleteQso: call('qso:delete'),
  checkCall: call('call:check'),
  suggestSections: call('section:suggest'),
  park: call('park:add'),
  unpark: call('park:take'),
  setEvent: call('settings:event'),
  setStation: call('settings:station'),
  setBonus: call('bonus:set'),
  chooseBackupDir: call('backup:choose'),
  backupNow: call('backup:now'),
  exportAdif: call('export:adif'),
  exportCabrillo: call('export:cabrillo'),
  getGeo: call('geo:get'),
  unlock: call('auth:unlock'),
  lock: call('auth:lock'),
  setPassword: call('auth:set'),
  addOperator: call('ops:add'),
  removeOperator: call('ops:remove'),
  checkFreq: call('freq:check'),
  setNetwork: call('settings:network'),
  setDashboard: call('settings:dashboard'),
  uploadNow: call('upload:now'),
  onChanged: (fn) => ipcRenderer.on('state:changed', () => fn()),
  onRig: (fn) => ipcRenderer.on('rig:state', (_e, st) => fn(st)),
  rigPorts: call('rig:ports'),
  setRig: call('settings:rig'),
  rigWpm: call('rig:wpm'),
  rigMacro: call('rig:macro'),
  rigCw: call('rig:cw'),
  rigStop: call('rig:stop'),
  setEntryCall: call('entry:call'),
  setMacros: call('macros:set'),
});
