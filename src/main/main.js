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
const { SyncNode, keyId } = require('../net/sync-node');
const { Uploader } = require('../net/uploader');

const BACKUP_EVERY_MS = 10 * 60 * 1000;
const UNLOCK_MS = 15 * 60 * 1000;
// Station settings any operator may change without the settings password.
const OPEN_STATION_KEYS = new Set(['operator', 'band', 'mode', 'theme']);
const ROOT = path.join(__dirname, '..', '..');

let store;
let win;
let backupTimer;
let unlockedUntil = 0;
let sync;
let uploader;

const DEFAULT_EVENT = { year: DEFAULT_YEAR, call: 'W4TRC', gotaCall: '', class: '1A', section: 'TN', power: 'low', club: '' };
const DEFAULT_STATION = { name: '', role: 'main', operator: '', band: '20m', mode: 'SSB', theme: 'light' };

// Settings shared by every station live in the store's shared settings and
// travel with sync. Older logs kept them in plain meta, so fall back to that.
function shared(name, fallback) {
  return store.getShared(name, store.getMeta(name, fallback));
}

function event() {
  return { ...DEFAULT_EVENT, ...shared('event', {}) };
}

function network() {
  return { eventKey: '', manualPeers: [], ...store.getMeta('network', {}) };
}

function dashboard() {
  return { url: '', secret: '', ...shared('dashboard', {}) };
}

function station() {
  return { ...DEFAULT_STATION, ...store.getMeta('station', {}) };
}

function claims() {
  return shared('bonuses', {});
}

// Operators known to this event: call, name and license class (E, A, G or T).
function operators() {
  return shared('operators', []);
}

// ---- settings password ---------------------------------------------------
// A simple shared password keeps casual hands out of event and station setup.
// It is stored as a salted scrypt hash, never as the password itself.
function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(String(pw), salt, 32).toString('hex') };
}

function passwordMatches(pw) {
  const rec = shared('settings_password', null);
  if (!rec) return true;
  const { hash } = hashPassword(pw, rec.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(rec.hash, 'hex'));
}

function authStatus() {
  const hasPassword = Boolean(shared('settings_password', null));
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
    network: networkState(),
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

// After any local change: tell peers to pull now and queue a dashboard upload.
function changed() {
  if (sync) sync.poke();
  if (uploader) uploader.nudge();
}

function notifyRenderer() {
  if (win && !win.isDestroyed()) win.webContents.send('state:changed');
}

function networkState() {
  const net = network();
  const dash = dashboard();
  const me = station();
  const peers = sync ? sync.peerList() : [];
  const warnings = [];
  const modeGroup = (m) => (MODES.find((x) => x.id === m) || {}).group;
  for (const p of peers) {
    if (!p.online) continue;
    if (p.clockSkewMs != null && Math.abs(p.clockSkewMs) > 60000) {
      warnings.push(`${p.name || p.address}'s clock is ${Math.round(Math.abs(p.clockSkewMs) / 1000)} s ${p.clockSkewMs > 0 ? 'ahead of' : 'behind'} this station`);
    }
    if (p.band === me.band && modeGroup(p.mode) === modeGroup(me.mode) && p.role !== 'gota' && me.role !== 'gota') {
      warnings.push(`${p.name || p.address} is also on ${me.band} ${modeGroup(me.mode)}: only one signal per band and mode`);
    }
  }
  return {
    keySet: Boolean(net.eventKey),
    keyId: net.eventKey ? keyId(net.eventKey) : '',
    eventKey: authStatus().unlocked ? net.eventKey : '',
    manualPeers: net.manualPeers,
    port: sync ? sync.port : null,
    peers,
    warnings,
    dashboardUrl: dash.url,
    dashboardSecretSet: Boolean(dash.secret),
    upload: uploader ? uploader.status : null,
  };
}

function registerIpc() {
  handle('state:get', () => state());
  handle('static:get', () => staticData());

  handle('qso:log', (input) => {
    const q = store.logQso(input, station());
    store.clearParkedCall(q.call);
    changed();
    return q;
  });
  handle('qso:update', (id, patch) => { const q = store.updateQso(id, patch, station()); changed(); return q; });
  handle('qso:delete', (id) => { const ok = store.deleteQso(id); changed(); return ok; });

  handle('settings:network', (patch) => {
    requireUnlocked();
    const next = { ...network() };
    if (patch.eventKey !== undefined) next.eventKey = String(patch.eventKey).trim();
    if (patch.manualPeers !== undefined) {
      next.manualPeers = String(patch.manualPeers).split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    }
    store.setMeta('network', next);
    sync.pullAll();
    return networkState();
  });
  handle('settings:dashboard', (patch) => {
    requireUnlocked();
    const next = { ...dashboard() };
    if (patch.url !== undefined) next.url = String(patch.url).trim();
    if (patch.secret !== undefined) next.secret = String(patch.secret).trim();
    store.setShared('dashboard', next);
    changed();
    return networkState();
  });
  handle('upload:now', async () => { await uploader.tick(); return networkState(); });
  handle('call:check', (call, band, modeGroup) => store.checkCall(call, band, modeGroup, station().role));
  handle('section:suggest', (text) => suggestSections(text));

  handle('park:add', (call) => store.park(call));
  handle('park:take', (slot) => store.unpark(slot));

  handle('settings:event', (patch) => { requireUnlocked(); store.setShared('event', { ...event(), ...patch }); changed(); return event(); });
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
    if (!p) { store.setShared('settings_password', null); changed(); return authStatus(); }
    if (p.length < 4) throw new Error('Use at least 4 characters');
    store.setShared('settings_password', hashPassword(p));
    changed();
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
    store.setShared('operators', list);
    changed();
    return list;
  });
  handle('ops:remove', (callsign) => {
    requireUnlocked();
    const list = operators().filter((o) => o.call !== normalizeCall(callsign));
    store.setShared('operators', list);
    changed();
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
    store.setShared('bonuses', c);
    changed();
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
  sync = new SyncNode({
    store,
    getConfig: () => network(),
    stationInfo: () => { const st = station(); return { name: st.name, operator: st.operator, band: st.band, mode: st.mode, role: st.role }; },
    port: Number(process.env.N4JHC_SYNC_PORT) || 47812,
    udpPort: Number(process.env.N4JHC_UDP_PORT) || 47811,
  });
  sync.on('changed', () => { uploader.nudge(); notifyRenderer(); });
  sync.on('error', (err) => console.error('sync:', err.message));
  sync.start().catch((err) => console.error('sync failed to start:', err.message));
  uploader = new Uploader({
    store,
    getConfig: () => {
      const ev = event();
      return { ...dashboard(), event: ev, station: station(), stats: buildStats(store.allQsos(), ev, claims()) };
    },
  });
  uploader.start();
  createWindow();
  backupTimer = setInterval(runBackup, BACKUP_EVERY_MS);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  clearInterval(backupTimer);
  if (uploader) uploader.stop();
  if (sync) sync.stop();
  if (store) { runBackup(); store.close(); store = null; }
});
