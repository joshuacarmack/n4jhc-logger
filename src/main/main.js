'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { LogStore, ValidationError } = require('../core/log-store');
const { buildStats } = require('../core/stats');
const { toAdif } = require('../core/adif');
const { toCabrillo } = require('../core/cabrillo');
const { rulesFor, DEFAULT_YEAR } = require('../core/rules');
const { BANDS, MODES } = require('../core/bands');
const { DIVISIONS, SHAPE_SECTIONS, suggestSections } = require('../core/sections');

const BACKUP_EVERY_MS = 10 * 60 * 1000;
const ROOT = path.join(__dirname, '..', '..');

let store;
let win;
let backupTimer;

const DEFAULT_EVENT = { year: DEFAULT_YEAR, call: 'W4TRC', gotaCall: '', class: '1A', section: 'TN', power: 'low', club: '' };
const DEFAULT_STATION = { name: '', role: 'main', operator: '', band: '20m', mode: 'SSB', theme: 'light' };

function event() {
  return { ...DEFAULT_EVENT, ...store.getMeta('event', {}) };
}

function station() {
  return { ...DEFAULT_STATION, ...store.getMeta('station', {}) };
}

function claims() {
  return store.getMeta('bonuses', {});
}

function backupDir() {
  return store.getMeta('backup_dir', path.join(app.getPath('documents'), 'N4JHC Logger Backups'));
}

function state() {
  const ev = event();
  return {
    event: ev,
    station: station(),
    stationId: store.stationId,
    claims: claims(),
    backupDir: backupDir(),
    lastBackup: store.getMeta('last_backup', null),
    parked: store.listParked(),
    recent: store.recent(100),
    stats: buildStats(store.allQsos(), ev, claims()),
  };
}

function staticData() {
  const rules = rulesFor(event().year);
  return { bands: BANDS, modes: MODES, divisions: DIVISIONS, shapeSections: SHAPE_SECTIONS, power: rules.power, bonuses: rules.bonuses };
}

// Wrap a handler so validation errors reach the UI as data, not exceptions.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      if (err instanceof ValidationError) return { ok: false, field: err.field, error: err.message };
      console.error(channel, err);
      return { ok: false, error: err.message || String(err) };
    }
  });
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

function runBackup() {
  try {
    const st = station();
    const name = (st.name || store.stationId.slice(0, 8)).replace(/[^A-Za-z0-9_-]+/g, '-');
    const file = path.join(backupDir(), `n4jhc-backup-${name}.adi`);
    writeAtomic(file, toAdif(store.allQsos(), event()));
    store.setMeta('last_backup', { at: Date.now(), file });
  } catch (err) {
    store.setMeta('last_backup', { at: Date.now(), error: err.message });
  }
}

function registerIpc() {
  handle('state:get', () => state());
  handle('static:get', () => staticData());

  handle('qso:log', (input) => {
    const q = store.logQso(input, station());
    store.clearParkedCall(q.call);
    return q;
  });
  handle('qso:update', (id, patch) => store.updateQso(id, patch, station()));
  handle('qso:delete', (id) => store.deleteQso(id));
  handle('call:check', (call, band, modeGroup) => store.checkCall(call, band, modeGroup, station().role));
  handle('section:suggest', (text) => suggestSections(text));

  handle('park:add', (call) => store.park(call));
  handle('park:take', (slot) => store.unpark(slot));

  handle('settings:event', (patch) => { store.setMeta('event', { ...event(), ...patch }); return event(); });
  handle('settings:station', (patch) => { store.setMeta('station', { ...station(), ...patch }); return station(); });
  handle('bonus:set', (id, value) => {
    const c = claims();
    if (!value) delete c[id];
    else c[id] = value;
    store.setMeta('bonuses', c);
    return c;
  });

  handle('backup:choose', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: backupDir() });
    if (r.canceled || !r.filePaths[0]) return backupDir();
    store.setMeta('backup_dir', r.filePaths[0]);
    runBackup();
    return backupDir();
  });
  handle('backup:now', () => { runBackup(); return store.getMeta('last_backup'); });

  handle('export:adif', async () => {
    const ev = event();
    const r = await dialog.showSaveDialog(win, { defaultPath: `${ev.call || 'log'}-field-day.adi`, filters: [{ name: 'ADIF', extensions: ['adi'] }] });
    if (r.canceled || !r.filePath) return null;
    writeAtomic(r.filePath, toAdif(store.allQsos(), ev, { version: app.getVersion() }));
    return r.filePath;
  });
  handle('export:cabrillo', async () => {
    const ev = event();
    const r = await dialog.showSaveDialog(win, { defaultPath: `${ev.call || 'log'}-field-day.log`, filters: [{ name: 'Cabrillo', extensions: ['log', 'cbr'] }] });
    if (r.canceled || !r.filePath) return null;
    writeAtomic(r.filePath, toCabrillo(store.allQsos(), ev, claims(), { createdBy: `N4JHC Logger ${app.getVersion()}` }));
    return r.filePath;
  });

  // Map shapes ship inside the app, so the map works with no internet.
  handle('geo:get', () => ({
    us: JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'geo', 'us-states-10m.json'), 'utf8')),
    canada: JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'geo', 'canada.geojson'), 'utf8')),
  }));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    title: 'N4JHC Logger',
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(ROOT, 'src', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  const dbFile = process.env.N4JHC_DB || path.join(app.getPath('userData'), 'n4jhc-log.sqlite');
  store = new LogStore(dbFile);
  registerIpc();
  createWindow();
  backupTimer = setInterval(runBackup, BACKUP_EVERY_MS);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  clearInterval(backupTimer);
  if (store) { runBackup(); store.close(); store = null; }
});
