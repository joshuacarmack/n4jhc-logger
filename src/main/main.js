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
const { BAND_PLAN, COMMON, LICENSE_NAMES, checkFrequency } = require('../core/bandplan');
const { normalizeCall, looksLikeCall } = require('../core/callsign');
const crypto = require('node:crypto');

const BACKUP_EVERY_MS = 10 * 60 * 1000;
const UNLOCK_MS = 15 * 60 * 1000;
// Station settings any operator may change without the settings password.
const OPEN_STATION_KEYS = new Set(['operator', 'band', 'mode', 'theme']);
const ROOT = path.join(__dirname, '..', '..');

let store;
let win;
let backupTimer;
let unlockedUntil = 0;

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

// Operators known to this event: call, name and license class (E, A, G or T).
function operators() {
  return store.getMeta('operators', []);
}

// ---- settings password ---------------------------------------------------
// A simple shared password keeps casual hands out of event and station setup.
// It is stored as a salted scrypt hash, never as the password itself.
function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pw), salt, 32).toString('hex') };
}

function passwordMatches(pw) {
  const rec = store.getMeta('settings_password', null);
  if (!rec) return true;
  const { hash } = hashPassword(pw, rec.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(rec.hash, 'hex'));
}

function authStatus() {
  const hasPassword = Boolean(store.getMeta('settings_password', null));
  return { hasPassword, unlocked: !hasPassword || Date.now() < unlockedUntil, until: hasPassword ? unlockedUntil : null };
}

function requireUnlocked() {
  if (!authStatus().unlocked) throw new Error('Settings are locked. Enter the settings password first.');
  unlockedUntil = Date.now() + UNLOCK_MS; // activity keeps it open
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
    operators: operators(),
    auth: authStatus(),
    recent: store.recent(100),
    stats: buildStats(store.allQsos(), ev, claims()),
  };
}

function staticData() {
  const rules = rulesFor(event().year);
  return { bands: BANDS, modes: MODES, divisions: DIVISIONS, shapeSections: SHAPE_SECTIONS, power: rules.power, bonuses: rules.bonuses, bandPlan: BAND_PLAN, common: COMMON, licenseNames: LICENSE_NAMES };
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

  handle('settings:event', (patch) => { requireUnlocked(); store.setMeta('event', { ...event(), ...patch }); return event(); });
  handle('settings:station', (patch) => {
    if (Object.keys(patch).some((k) => !OPEN_STATION_KEYS.has(k))) requireUnlocked();
    store.setMeta('station', { ...station(), ...patch });
    return station();
  });

  handle('auth:unlock', (pw) => {
    if (!passwordMatches(pw)) throw new Error('Wrong password');
    unlockedUntil = Date.now() + UNLOCK_MS;
    return authStatus();
  });
  handle('auth:lock', () => { unlockedUntil = 0; return authStatus(); });
  handle('auth:set', (pw) => {
    requireUnlocked();
    const p = String(pw || '');
    if (!p) { store.setMeta('settings_password', null); return authStatus(); }
    if (p.length < 4) throw new Error('Use at least 4 characters');
    store.setMeta('settings_password', hashPassword(p));
    unlockedUntil = Date.now() + UNLOCK_MS;
    return authStatus();
  });

  handle('ops:add', (op) => {
    const call = normalizeCall(op && op.call);
    if (!looksLikeCall(call)) throw new Error('Operator callsign looks wrong');
    const license = ['E', 'A', 'G', 'T'].includes(op.license) ? op.license : '';
    const list = operators().filter((o) => o.call !== call);
    list.push({ call, name: String(op.name || '').trim(), license });
    list.sort((a, b) => a.call.localeCompare(b.call));
    store.setMeta('operators', list);
    return list;
  });
  handle('ops:remove', (callsign) => {
    requireUnlocked();
    const list = operators().filter((o) => o.call !== normalizeCall(callsign));
    store.setMeta('operators', list);
    return list;
  });
  handle('freq:check', (khz, band, modeGroup) => {
    const op = operators().find((o) => o.call === station().operator);
    return checkFrequency(khz, { band, modeGroup, license: op ? op.license : undefined });
  });
  handle('bonus:set', (id, value) => {
    const c = claims();
    if (!value) delete c[id];
    else c[id] = value;
    store.setMeta('bonuses', c);
    return c;
  });

  handle('backup:choose', async () => {
    requireUnlocked();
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
