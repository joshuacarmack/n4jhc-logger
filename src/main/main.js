'use strict';

const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { app, BrowserWindow, ipcMain, dialog, shell, screen, powerMonitor, powerSaveBlocker, systemPreferences } = require('electron');
const { buildSummary, bonusChecklist } = require('../core/summary');
const { buildRecap } = require('../core/recap');
const { LABEL_SHEETS, CLOSINGS, countPrint, buildLabels, buildContactReport, buildCardList } = require('../core/qsl');
const { sectionMapSvg, sectionMapShapes } = require('../core/section-map-svg');
const { buildVisitor } = require('../core/visitor');
const { findDupes } = require('../core/scoring');
const { LogStore, ValidationError } = require('../core/log-store');
const { buildStats } = require('../core/stats');
const { toAdif, toPotaFiles } = require('../core/adif');
const { CONTACTS_NEEDED, isPota, parseParks, potaStats } = require('../core/parks');
const { toCabrillo } = require('../core/cabrillo');
const { rulesFor, DEFAULT_YEAR, EVENT_CHOICES, GENERAL_ID, isGeneral, isPublic, specialEventId, eventIdFor, contestWindow } = require('../core/rules');
const { STATE_GROUPS, isState, normalizeState } = require('../core/states');
const { MODES, bandsFor } = require('../core/bands');
const { DIVISIONS, SECTIONS, SHAPE_SECTIONS, suggestSections } = require('../core/sections');
const { BAND_PLAN, COMMON, LICENSE_NAMES, checkFrequency } = require('../core/bandplan');
const { normalizeCall, looksLikeCall } = require('../core/callsign');
const crypto = require('node:crypto');
const { SyncNode, keyId } = require('../net/sync-node');
const { Uploader } = require('../net/uploader');
const { IcomRig } = require('../rig/icom');
const { KenwoodRig } = require('../rig/kenwood');
const { listPorts } = require('../rig/serial-rig');
const { DEFAULT_MACROS, GENERAL_MACROS, POTA_MACROS, fillMacro } = require('../rig/macros');
const { Synthesizer, spokenText } = require('../rig/speech');
const { NeuralVoices } = require('../rig/neural-voices');
const { loggerMode, cwTimeline } = require('../rig/civ');
const { bandForFreq } = require('../core/bandplan');
const { startControlServer } = require('./control-server');
const { checkForUpdate, holdInstall, REPO } = require('./update-check');
const { machineMark } = require('./machine');
const APP_VERSION = require('../../package.json').version;
const { listContacts, matchesText } = require('../core/contacts');
const { listHistory } = require('../core/history');
const { startAdminServer, gatherStations } = require('../net/admin-server');
const { Tablet, newTabletCode, bandClash } = require('../net/tablet');
const qrcode = require('qrcode-generator');
const { buildReadiness } = require('../core/readiness');
const { checkLog } = require('../core/log-check');
const { powerView } = require('../core/power');
const { WsjtxListener, DEFAULT_PORT: WSJTX_PORT, SPECIAL_OPS, FIELD_DAY_OP } = require('../rig/wsjtx');
const { logWsjtxQso } = require('../rig/wsjtx-log');

const BACKUP_EVERY_MS = 10 * 60 * 1000;
const UNLOCK_MS = 15 * 60 * 1000;
// Station settings any operator may change without the settings password.
const OPEN_STATION_KEYS = new Set(['operator', 'band', 'mode', 'theme', 'esm']);
const ROOT = path.join(__dirname, '..', '..');

let store;
let win;
let backupTimer;
let unlockedUntil = 0;
let sync;
let uploader;
let rig = null;
let rigTimer = null;
let rigState = { connected: false, freqHz: null, mode: null, error: null, sendingUntil: 0 };
let entryCall = '';
let wsjtx = null;
let wsjtxLog = []; // last few WSJT-X results, newest first
let controlServer = null;
let adminServer = null;
let adminError = null;
let tablet = null; // the entry page for tablets and phones
let dbFile = '';
let cpuSample = { at: 0, times: null, pct: null };
let synth = null; // text to speech for phone messages
let speech = null; // the synthesized message playing now: { id, done, timer, ptt }
let speechSeq = 0;
let speechRun = 0; // goes up with every new message and every Stop, so one still being prepared knows it is off
let keyingRun = 0; // the message that last asked the radio to transmit
let preparing = 0; // the run of the on-air message being prepared, 0 if none
let prerenderTimer = null;

const DEFAULT_EVENT = { contest: 'ARRL-FD', year: DEFAULT_YEAR, call: 'W4TRC', gotaCall: '', class: '1A', section: 'TN', power: 'low', club: '' };
const DEFAULT_STATION = { name: '', role: 'main', operator: '', band: '20m', mode: 'SSB', theme: 'light' };

// Settings shared by every station live in the store's shared settings and
// travel with sync. Older logs kept them in plain meta, so fall back to that.
function shared(name, fallback) {
  return store.getShared(name, store.getMeta(name, fallback));
}

// The event settings as stored. For a general or special event log they say only
// which one is on; its name and callsign are kept under special:<id>, so using a
// special event call never touches the club's Field Day call.
function storedEvent() {
  return { ...DEFAULT_EVENT, ...shared('event', {}) };
}

// When an event is picked. Always later than the last pick, even on a slow clock,
// because the public board shows the newest one.
function pickedNow() {
  return Math.max(Date.now(), (storedEvent().chosen || 0) + 1);
}

function specialEvent(id) {
  return { name: '', call: '', section: '', ...shared(`special:${id}`, {}) };
}

function event() {
  const ev = storedEvent();
  if (!isGeneral(ev)) return ev;
  const sp = specialEvent(eventIdFor(ev));
  return { ...ev, name: sp.name || rulesFor(ev).name, call: sp.call || ev.call, section: sp.section || ev.section, type: sp.type || '', parks: sp.parks || [], class: '', gotaCall: '' };
}

// What Setup offers: the contests, the everyday log, then special events, newest first.
function eventChoices() {
  const counts = store.eventCounts();
  const specials = Object.entries(store.sharedWithPrefix('special:')).filter(([id]) => id !== GENERAL_ID)
    .sort((a, b) => (b[1].created || 0) - (a[1].created || 0));
  return [
    ...EVENT_CHOICES.map((c) => { const id = eventIdFor(c); return { id, contest: c.contest, year: c.year, label: c.label, qsos: (counts[id] || 0) + (id === 'FD2026' ? counts.FD || 0 : 0) }; }),
    { id: GENERAL_ID, contest: 'GENERAL', special: GENERAL_ID, label: specialEvent(GENERAL_ID).name || rulesFor({ contest: 'GENERAL' }).name, qsos: counts[GENERAL_ID] || 0 },
    ...specials.map(([id, sp]) => ({ id, contest: 'GENERAL', special: id, label: `${sp.name} (${sp.call})`, qsos: counts[id] || 0 })),
  ];
}

function network() {
  return { eventKey: '', manualPeers: [], adminEnabled: true, ...store.getMeta('network', {}) };
}

// Logging from a tablet: on or off, and the code it takes, for every station.
function tabletConfig() {
  return { on: false, code: '', ...shared('tablet', {}) };
}

// `make` is 'icom' or 'kenwood'; `baud` can be 'auto' on a Kenwood.
function rigConfig() {
  return { enabled: false, make: 'icom', port: '', baud: 19200, address: '94', wpm: 25, follow: true, breakIn: 'semi', ...store.getMeta('rig', {}) };
}

// WSJT-X/JTDX over UDP. Each station's own; no settings password needed.
function wsjtxConfig() {
  return { enabled: false, port: WSJTX_PORT, group: '', follow: true, ...store.getMeta('wsjtx', {}) };
}

// The CW reader listens to the radio's receive audio (this station's own):
//   input  the sound device the radio's audio comes in on, by id and label
//   pitch  the radio's CW pitch in Hz: where the tuned station is heard
//   scanKind   receive mode for the wide scan: 'AM' (9 kHz) or 'FM' (15 kHz)
//   ifFlipped  does the radio's IF signal run backwards? Not on a real IC-7300; null means measure it
function cwReadConfig() {
  return { enabled: false, inputId: '', inputLabel: '', pitch: 600, scanKind: 'AM', ifFlipped: false, ...store.getMeta('cwread', {}) };
}

// Phone messages from the computer's text to speech (this station's own):
//   source  'memory' plays the radio's voice memories T1-T8, 'tts' speaks the message text
//   output  the sound device wired to the radio (IC-7300: "USB Audio CODEC"), by id and label
//   ptt     'civ' keys the radio by command (CI-V, or TX on a Kenwood) while it plays; 'vox' leaves keying to the radio's VOX
function voiceConfig() {
  return { source: 'memory', voice: '', rate: 0, volume: 100, outputId: '', outputLabel: '', ptt: 'civ', leadMs: 250, phonetic: true, sectionNames: true, ...store.getMeta('voice', {}) };
}

function voiceView() {
  const neural = synth && synth.neural;
  return {
    ...voiceConfig(), available: Boolean(synth && synth.available), playing: Boolean(speech),
    neuralAvailable: Boolean(neural && neural.available), neural: neural ? neural.list() : [],
  };
}

function defaultMacros() {
  const ev = event();
  return isPota(ev) ? POTA_MACROS : isGeneral(ev) ? GENERAL_MACROS : DEFAULT_MACROS;
}

function macrosKey() {
  const ev = event();
  return isPota(ev) ? 'macros_pota' : isGeneral(ev) ? 'macros_general' : 'macros';
}

function macros() {
  const saved = shared(macrosKey(), null);
  return defaultMacros().map((d, i) => ({ ...d, ...(saved && saved[i] ? saved[i] : {}) }));
}

function controlToken() {
  let t = store.getMeta('control_token', null);
  if (!t) { t = crypto.randomBytes(6).toString('hex'); store.setMeta('control_token', t); }
  return t;
}

function dashboard() {
  return { url: '', secret: '', ...shared('dashboard', {}) };
}

function station() {
  const st = { ...DEFAULT_STATION, ...store.getMeta('station', {}) };
  // Left on 60, 30, 17 or 12 m by a general log, then switched to a contest.
  if (!bandsFor(isGeneral(storedEvent())).some((b) => b.id === st.band)) st.band = DEFAULT_STATION.band;
  return st;
}

function bonusNotes() {
  return store.getSharedMap('bonus_notes', shared('bonus_notes', {}));
}

function claims() {
  return store.getSharedMap('bonuses', shared('bonuses', {}));
}

// Operators known to this event: call, name and license class (E, A, G or T).
function operators() {
  const byCall = store.getSharedMap('operators', Object.fromEntries(shared('operators', []).map((o) => [o.call, o])));
  return Object.values(byCall).sort((a, b) => a.call.localeCompare(b.call));
}

// For export file names. A slash (W4TRC/P) would make a folder.
function fileCall(ev) {
  return (ev.call || 'log').replace(/[\\/:*?"<>|]/g, '-');
}

function cleanEventName(text) {
  const name = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!name) throw new Error('Give the event a name');
  return name;
}

function cleanEventCall(text) {
  const call = normalizeCall(text);
  if (!looksLikeCall(call)) throw new Error('The event callsign looks wrong');
  return call;
}

function cleanParks(text) {
  const parks = parseParks(text);
  if (!parks.length) throw new Error('Enter the park number, like US-2169');
  return parks;
}

// The state or province our park is in. May be empty: pota.app then asks for it.
function cleanState(text) {
  const s = normalizeState(text);
  if (s && !isState(s)) throw new Error('The state should be a US state or Canadian province, like TN. Leave it empty anywhere else.');
  return s;
}

// "field-day" or "race-day-2027", for export file names.
function fileSlug(ev) {
  return isGeneral(ev) ? ev.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'log' : 'field-day';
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

// The store asks this whenever it needs to know which event is current, so a
// change of event from any station applies straight away.
function eventContext() {
  const ev = event();
  const rules = rulesFor(ev);
  return { id: eventIdFor(ev), general: isGeneral(ev), parks: isPota(ev) ? ev.parks : null, classLetters: rules.classLetters, classHelp: rules.classHelp, extraSections: rules.extraSections };
}

// ---- update notices ----------------------------------------------------
// A quiet look at GitHub's latest release: at startup and every 6 hours, only
// telling the operator. Nothing is downloaded or installed by the app.
let updateInfo = null;
let updateLastChecked = 0;
let latestRelease = ''; // the newest version GitHub told us about, '' until asked
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;

function updateChecksOn() {
  return !process.env.N4JHC_NO_UPDATE_CHECK && store.getMeta('update_checks', true) !== false;
}

async function runUpdateCheck(force = false) {
  if (!force && !updateChecksOn()) return updateView();
  const { reached, update: found } = await checkForUpdate(APP_VERSION);
  if (!reached) return { ...updateView(), unreachable: true }; // offline: keep what we knew
  updateLastChecked = Date.now();
  latestRelease = found ? found.version : APP_VERSION;
  const changed = JSON.stringify(found) !== JSON.stringify(updateInfo);
  updateInfo = found;
  if (found) startAutoDownload();
  if (changed) notifyRenderer();
  return updateView();
}

function updateView() {
  return {
    current: APP_VERSION, available: updateInfo, dismissed: store.getMeta('update_dismissed', ''), checks: updateChecksOn(), lastChecked: updateLastChecked,
    auto: canAutoUpdate(), installOnQuit: installOnQuit(), held: Boolean(autoState) && installOnQuit() && installHeld(), download: autoState,
  };
}

// Windows, installed copy: electron-updater fetches the new release in the
// background and installs it when the operator clicks Restart and install, or
// when the logger is closed. Never in the middle of operating. Mac (unsigned)
// and the portable exe can't update themselves, so they keep the notice.
let autoUpdater = null;
let autoState = null; // { status: 'downloading' | 'downloaded' | 'error', version, percent, error }

function canAutoUpdate() {
  return process.platform === 'win32' && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR && !process.env.N4JHC_NO_UPDATE_CHECK;
}

function installOnQuit() {
  return store.getMeta('update_install_on_quit', true) !== false;
}

// Closing the logger in the middle of an event must not change its version.
function installHeld() {
  const last = store.allQsos().at(-1);
  return holdInstall({ now: Date.now(), window: contestWindow(event()), lastContact: last ? last.ts_epoch : 0 });
}

function setupAutoUpdater() {
  if (!canAutoUpdate()) return;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch (err) {
    console.error('electron-updater:', err.message);
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = installOnQuit();
  autoUpdater.logger = null;
  const set = (st) => { autoState = st; notifyRenderer(); };
  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => { if (!autoState || Math.floor(p.percent) !== autoState.percent) set({ ...autoState, status: 'downloading', percent: Math.floor(p.percent) }); });
  autoUpdater.on('update-downloaded', (i) => set({ status: 'downloaded', version: i.version, percent: 100 }));
  autoUpdater.on('error', (err) => { if (autoState && autoState.status === 'downloading') set({ ...autoState, status: 'error', error: String(err && err.message || err).slice(0, 200) }); });
}

function startAutoDownload() {
  if (!autoUpdater || (autoState && (autoState.status === 'downloading' || autoState.status === 'downloaded'))) return;
  autoUpdater.checkForUpdates().catch(() => {});
}

// Stats with the Operators tab's numbers: the operator list, and who is on
// this station and every station it syncs with.
function fullStats(qsos = store.allQsos(), ev = event()) {
  const st = station();
  return buildStats(qsos, ev, claims(), Date.now(), {
    roster: operators(),
    self: { id: store.stationId, name: st.name, operator: st.operator, band: st.band, mode: st.mode, role: st.role },
    peers: sync ? sync.peerList() : [],
  });
}

function state() {
  const ev = event();
  const stats = fullStats(store.allQsos(), ev);
  return {
    event: ev,
    station: station(),
    stationId: store.stationId,
    claims: claims(),
    bonusNotes: bonusNotes(),
    bonusChecklist: bonusChecklist(ev, claims(), bonusNotes(), stats.score),
    eventId: eventIdFor(ev),
    eventChoices: eventChoices(),
    backupDir: backupDir(),
    lastBackup: store.getMeta('last_backup', null),
    parked: store.listParked(),
    operators: operators(),
    network: networkState(),
    rig: rigView(),
    voice: voiceView(),
    wsjtx: wsjtxView(),
    cwread: cwReadConfig(),
    macros: macros(),
    control: { port: controlServer ? controlServer.port : null, token: authStatus().unlocked ? controlToken() : '' },
    auth: authStatus(),
    update: updateView(),
    recent: store.recent(100),
    stats,
  };
}

function staticData() {
  const ev = event();
  const rules = rulesFor(ev);
  // Winter Field Day objectives show in the same checklist as ARRL bonuses.
  const bonuses = rules.scoring === 'objectives'
    ? rules.objectives.map((o) => ({ id: o.id, label: o.label, points: o.om, om: o.om, derived: Boolean(o.derived), classes: rules.classLetters }))
    : rules.bonuses;
  return { eventId: eventIdFor(ev), contest: rules.contest, contestName: rules.name, scoring: rules.scoring, classHelp: rules.classHelp, categories: rules.categories || null, bannedModes: rules.bannedModes, pointsByModeGroup: rules.pointsByModeGroup, gotaBonusPerQso: rules.gotaBonusPerQso, general: isGeneral(ev), pota: isPota(ev), stateGroups: STATE_GROUPS, bands: bandsFor(isGeneral(ev)), modes: MODES, divisions: DIVISIONS, shapeSections: SHAPE_SECTIONS, power: rules.power, bonuses, bandPlan: BAND_PLAN, common: COMMON, licenseNames: LICENSE_NAMES, defaultMacros: defaultMacros(), labelSheets: LABEL_SHEETS.map((s) => ({ id: s.id, name: s.name })), labelClosings: CLOSINGS };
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

function readSectionShapes() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'geo', 'sections.geojson'), 'utf8'));
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

// A PDF keeps the page size and position exact, which label sheets need. The page
// goes through a temporary file because a long log is too big for a data: address.
async function htmlToPdf(html, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n4jhc-print-'));
  const page = new BrowserWindow({ show: false, webPreferences: { javascript: false, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  try {
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, html, 'utf8');
    await page.loadFile(file);
    return await page.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, ...options });
  } finally {
    if (!page.isDestroyed()) page.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const PAGE_NUMBERS = {
  displayHeaderFooter: true,
  headerTemplate: '<span></span>',
  footerTemplate: '<div style="font: 8px Arial, sans-serif; width: 100%; text-align: center">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
};
const PRINTS = {
  labels: { build: buildLabels, name: 'qsl-labels' },
  report: { build: buildContactReport, name: 'contacts', pdf: PAGE_NUMBERS },
  cards: { build: buildCardList, name: 'qsl-list', pdf: PAGE_NUMBERS },
};

function runBackup() {
  try {
    const st = station();
    const name = (st.name || store.stationId.slice(0, 8)).replace(/[^A-Za-z0-9_-]+/g, '-');
    const ev = event();
    // Each special event keeps its own backup file.
    const file = path.join(backupDir(), `n4jhc-backup-${name}${isGeneral(ev) ? `-${eventIdFor(ev)}` : ''}.adi`);
    writeAtomic(file, toAdif(store.allQsos(), ev));
    store.setMeta('last_backup', { at: Date.now(), file });
  } catch (err) {
    store.setMeta('last_backup', { at: Date.now(), error: err.message });
  }
}

// A computer that only runs the visitor screen: nobody signed in and no radio.
// Its band and mode mean nothing, so no station should be warned about them.
function displayOnly() {
  return Boolean(visitorWin && !visitorWin.isDestroyed()) && !station().operator && !rigState.connected;
}

// After any local change: tell peers to pull now and queue a dashboard upload.
function changed() {
  notifyNeeded();
  if (sync) sync.poke();
  if (uploader) uploader.nudge();
}

function notifyRenderer() {
  if (win && !win.isDestroyed()) win.webContents.send('state:changed');
  notifyNeeded();
}

function notifyNeeded() {
  for (const w of [neededWin, visitorWin]) if (w && !w.isDestroyed()) w.webContents.send('state:changed');
}

// ---- admin dashboard ---------------------------------------------------------
// Tailscale hands out addresses in 100.64.0.0/10.
function isTailscale(addr) {
  const m = /^100\.(\d+)\./.exec(addr);
  return Boolean(m && Number(m[1]) >= 64 && Number(m[1]) <= 127);
}

function interfaces() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.internal || a.family !== 'IPv4') continue;
      out.push({ name, address: a.address, netmask: a.netmask, mac: a.mac, tailscale: isTailscale(a.address) || /tailscale/i.test(name) });
    }
  }
  return out;
}

function sampleCpu() {
  const times = os.cpus().map((c) => c.times);
  if (cpuSample.times && times.length === cpuSample.times.length) {
    let busy = 0;
    let all = 0;
    times.forEach((t, i) => {
      const o = cpuSample.times[i];
      const d = (k) => t[k] - o[k];
      const tot = d('user') + d('nice') + d('sys') + d('idle') + d('irq');
      all += tot;
      busy += tot - d('idle');
    });
    cpuSample.pct = all > 0 ? Math.round((busy / all) * 100) : null;
  }
  cpuSample = { ...cpuSample, at: Date.now(), times };
}

function adminUrls() {
  if (!adminServer) return [];
  return interfaces().map((i) => ({ url: `http://${i.address}:${adminServer.port}/`, name: i.name, tailscale: i.tailscale }));
}

// ---- battery warning ---------------------------------------------------------
// Whether there is outside power comes from the system. The charge and time left
// only Chromium knows (navigator.getBattery), so the window reports them.
let battery = { pct: null, minutes: null, dismissed: null };

function isOnBattery() {
  try { return powerMonitor.isOnBatteryPower(); } catch { return null; /* not supported */ }
}

function currentPower() {
  const onBattery = isOnBattery();
  if (!onBattery) battery.dismissed = null; // the next outage warns again
  return powerView({ ...battery, onBattery });
}

function watchPower() {
  const tell = () => { if (win && !win.isDestroyed()) win.webContents.send('power:changed'); };
  for (const ev of ['on-battery', 'on-ac', 'resume']) powerMonitor.on(ev, tell);
}

// This station's status for the admin dashboard. No secrets: no event key,
// ingest secret, password hash or control key.
function localStatus() {
  const ev = event();
  const st = station();
  const qsos = store.allQsos();
  const stats = fullStats(qsos, ev);
  const now = Date.now();
  const last = qsos.reduce((m, q) => Math.max(m, q.ts_epoch || 0), 0);
  let dbBytes = null;
  try { dbBytes = fs.statSync(dbFile).size + (fs.existsSync(dbFile + '-wal') ? fs.statSync(dbFile + '-wal').size : 0); } catch { /* memory or missing */ }
  const mem = process.memoryUsage();
  const dash = dashboard();
  let dashHost = '';
  try { dashHost = dash.url ? new URL(dash.url).host : ''; } catch { dashHost = dash.url; }
  const onBattery = isOnBattery();
  const net = networkState({ full: true });
  return {
    id: store.stationId,
    clock: now,
    vector: store.syncVector(),
    station: { name: st.name, role: st.role, operator: st.operator, band: st.band, mode: st.mode },
    event: { call: ev.call, class: ev.class, section: ev.section, contest: ev.contest, year: ev.year, id: eventIdFor(ev), name: isGeneral(ev) ? ev.name : '', type: ev.type || '' },
    app: {
      version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome,
      platform: process.platform, arch: process.arch, osRelease: os.release(), osVersion: typeof os.version === 'function' ? os.version() : '',
      hostname: os.hostname(), pid: process.pid,
      latest: latestRelease, updateReady: autoState && autoState.status === 'downloaded' ? autoState.version : '',
    },
    system: {
      uptimeS: Math.round(os.uptime()), appUptimeS: Math.round(process.uptime()), cpuPct: cpuSample.pct, cpuCount: os.cpus().length,
      cpuModel: (os.cpus()[0] || {}).model || '', memTotal: os.totalmem(), memFree: os.freemem(), rss: mem.rss, heapUsed: mem.heapUsed, onBattery,
    },
    interfaces: interfaces(),
    ports: { sync: sync ? sync.port : null, udp: sync ? sync.udpPort : null, admin: adminServer ? adminServer.port : null, control: controlServer ? controlServer.port : null },
    log: {
      dbBytes, qsos: qsos.length, qsosAllEvents: store.allQsos({ allEvents: true }).length,
      dupes: findDupes(qsos.filter((q) => !q.deleted)).size, score: stats.score.total ?? null, lastQsoAt: last || null,
      last10: qsos.filter((q) => now - q.ts_epoch < 10 * 60000).length, last60: qsos.filter((q) => now - q.ts_epoch < 60 * 60000).length,
      parked: store.listParked().length,
    },
    sync: sync ? sync.adminStats() : null,
    upload: uploader ? { ...uploader.status, host: dashHost, configured: Boolean(dash.url && dash.secret) } : null,
    operators: { ...stats.operatorStats, onAir: stats.onAir },
    rig: (() => { const r = rigView(); return { enabled: r.enabled, model: r.model, connected: r.connected, port: r.port, freqKhz: r.freqKhz, mode: r.mode, error: r.error, wpm: r.wpm }; })(),
    backup: store.getMeta('last_backup', null),
    warnings: net.warnings,
    keyId: net.keyId,
    keySet: net.keySet,
    passwordSet: Boolean(shared('settings_password', null)),
  };
}

// ---- ready check -------------------------------------------------------------
// Stations heard before, so the Ready check can say one is missing even after
// this logger restarts. Kept on this station only.
const KNOWN_STATION_MS = 60 * 24 * 60 * 60 * 1000;

function rememberStations() {
  if (!store || !sync) return {};
  const now = Date.now();
  const known = store.getMeta('known_stations', {});
  const next = Object.fromEntries(Object.entries(known).filter(([id, k]) => id !== store.stationId && now - k.lastSeen < KNOWN_STATION_MS));
  for (const p of sync.peerList()) if (p.id && p.lastSeen && p.lastSeen > (next[p.id]?.lastSeen || 0)) next[p.id] = { ...next[p.id], name: p.name, lastSeen: p.lastSeen };
  if (JSON.stringify(next) !== JSON.stringify(known)) store.setMeta('known_stations', next);
  return next;
}

let releaseAskedAt = 0;
async function readiness() {
  // Not asked since the logger started, or there was no internet then: ask now, without waiting.
  if (!latestRelease && Date.now() - releaseAskedAt > 60000) { releaseAskedAt = Date.now(); runUpdateCheck().catch(() => {}); }
  const status = await gatherStations(sync, localStatus());
  return buildReadiness({ status, known: rememberStations(), full: authStatus().unlocked, foreignKeys: sync.foreignCount(), silent: sync.silentManualPeers() });
}

// The log check, with the contacts each finding is about. What someone marked as
// right is shared, one setting per finding, so two stations never undo each other.
function logCheck() {
  const ev = event();
  const qsos = store.allQsos();
  const byId = new Map(qsos.map((q) => [q.id, q]));
  const r = checkLog(qsos, ev, store.sharedWithPrefix(`logok:${eventIdFor(ev)}:`));
  const show = (f) => ({ ...f, total: f.ids.length, qsos: f.ids.slice(0, 20).map((id) => byId.get(id)) });
  return { contacts: r.contacts, open: r.open.map(show), accepted: r.accepted.map(show) };
}

// The admin page takes the settings password; with none set, the event key.
function checkAdminPassword(pw) {
  if (shared('settings_password', null)) return passwordMatches(pw) ? { ok: true } : { ok: false, reason: 'Wrong password' };
  const key = network().eventKey;
  if (!key) return { ok: false, reason: 'Set a settings password or an event key on this station first' };
  const a = Buffer.from(String(pw));
  const b = Buffer.from(key);
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'Wrong password' };
}

// The admin page and the tablet page share this server. It runs while either is
// on. One change at a time, or two calls could both try to open the port.
let applyingAdmin = Promise.resolve();
function applyAdminServer() {
  applyingAdmin = applyingAdmin.then(applyAdminServerNow);
  return applyingAdmin;
}

async function applyAdminServerNow() {
  if (!store) return; // quitting
  const want = network().adminEnabled !== false || tabletConfig().on;
  if (want && !adminServer) {
    try {
      adminServer = await startAdminServer({
        port: Number(process.env.N4JHC_ADMIN_PORT) || 47813,
        sync,
        localStatus,
        contacts: (filter) => listContacts(store.allQsos(), filter),
        history: (filter) => listHistory(store.history(), filter),
        checkPassword: checkAdminPassword,
        staticDir: path.join(ROOT, 'src', 'admin'),
        adminOn: () => network().adminEnabled !== false,
        tablet,
      });
      adminError = null;
    } catch (err) {
      adminError = err.code === 'EADDRINUSE' ? 'Port 47813 is already in use' : err.message;
      console.error('admin server:', err.message);
    }
  } else if (!want && adminServer) {
    await adminServer.close();
    adminServer = null;
  }
}

// ---- tablet ----------------------------------------------------------------
function tabletEventInfo() {
  const ev = event();
  const rules = rulesFor(ev);
  return {
    eventId: eventIdFor(ev), eventName: rules.name, eventCall: ev.call, eventClass: ev.class, eventSection: ev.section,
    general: isGeneral(ev), pota: isPota(ev), gota: !isGeneral(ev) && Boolean(ev.gotaCall),
    bands: bandsFor(isGeneral(ev)).map((b) => b.id), modes: MODES.map(({ id, group }) => ({ id, group })), bannedModes: rules.bannedModes, contestName: rules.name,
    classLetters: rules.classLetters, classHelp: rules.classHelp,
    sections: isGeneral(ev) ? [] : [...SECTIONS.map((s) => [s.code, s.name]), ['DX', 'Outside US/Canada'], ...rules.extraSections.map((s) => [s, s === 'MX' ? 'Mexico' : s])],
    operators: operators().map(({ call, name }) => ({ call, name })),
    stationName: station().name || 'a station',
  };
}

// Everyone else on the air: this station, the others it hears, and tablets on any of them.
function onAirExcept(tabletId) {
  const me = station();
  const peers = sync ? sync.peerList().filter((p) => p.online) : [];
  return [
    ...(displayOnly() ? [] : [{ ...me, name: me.name || 'The station you log through' }]),
    ...peers.filter((p) => !p.display).map((p) => ({ ...p, name: p.name || p.address })),
    ...tabletsOnAir().filter((t) => t.id !== tabletId),
  ];
}

// A tablet that moved to another station can be listed on both for half a minute.
function tabletsOnAir() {
  const here = tablet ? tablet.inUse().map((t) => ({ ...t, via: station().name || 'this station' })) : [];
  const there = (sync ? sync.peerList() : []).filter((p) => p.online).flatMap((p) => p.tablets.map((t) => ({ ...t, via: p.name || p.address })));
  return [...new Map([...there, ...here].map((t) => [t.id, t])).values()];
}

function tabletHosts() {
  return (sync ? sync.peerList() : []).filter((p) => p.online && p.tabletPort).map((p) => `http://${p.address}:${p.tabletPort}`);
}

// Where a tablet opens the page, with a QR code that carries the tablet code too.
let qrCache = { key: '', links: [] };
function tabletLinks() {
  const { on, code } = tabletConfig();
  if (!on || !adminServer) return [];
  const addrs = interfaces().sort((a, b) => a.tailscale - b.tailscale);
  const key = JSON.stringify([code, adminServer.port, addrs]);
  if (key !== qrCache.key) {
    qrCache = { key, links: addrs.map((i) => {
      const url = `http://${i.address}:${adminServer.port}/log`;
      const qr = qrcode(0, 'M');
      qr.addData(`${url}#code=${code}`);
      qr.make();
      return { url, name: i.name, tailscale: i.tailscale, qr: `data:image/svg+xml;base64,${Buffer.from(qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true })).toString('base64')}` };
    }) };
  }
  return qrCache.links;
}

// Operators see only who is on and where; addresses, ports, keys, errors and
// the admin dashboard need the settings unlocked. localStatus() asks for full.
function networkState({ full = authStatus().unlocked } = {}) {
  const net = network();
  const dash = isPublic(event()) ? dashboard() : { ...dashboard(), secret: '' };
  const me = station();
  const peers = sync ? sync.peerList() : [];
  const warnings = [];
  const modeGroup = (m) => (MODES.find((x) => x.id === m) || {}).group;
  for (const p of peers) {
    if (!p.online) continue;
    if (p.clockSkewMs != null && Math.abs(p.clockSkewMs) > 60000) {
      warnings.push({ kind: 'clock', text: `${p.name || p.address}'s clock is ${Math.round(Math.abs(p.clockSkewMs) / 1000)} s ${p.clockSkewMs > 0 ? 'ahead of' : 'behind'} this station` });
    }
    if (!p.display && !displayOnly() && p.band === me.band && modeGroup(p.mode) === modeGroup(me.mode) && p.role !== 'gota' && me.role !== 'gota') {
      warnings.push({ kind: 'band', text: `${p.name || p.address} (${p.operator || 'no operator'}) is also on ${me.band} ${modeGroup(me.mode)}.${isGeneral(event()) ? '' : ' Only one signal per band and mode is allowed.'}` });
    }
  }
  const tablets = tabletsOnAir();
  const clash = displayOnly() ? null : bandClash(me, tablets);
  if (clash) warnings.push({ kind: 'band', text: `${clash.name} (${clash.operator || 'no operator'}), a tablet, is also on ${me.band} ${modeGroup(me.mode)}.${isGeneral(event()) ? '' : ' Only one signal per band and mode is allowed.'}` });
  if (!full) {
    return {
      locked: true,
      keySet: Boolean(net.eventKey),
      tablets,
      peers: peers.filter((p) => p.lastSeen).map((p) => ({ id: p.id, name: p.name, operator: p.operator, band: p.band, mode: p.mode, role: p.role, online: p.online, lastSeen: p.lastSeen })),
      warnings,
      upload: uploader ? { state: uploader.status.state } : null,
      dashboardOn: Boolean(dash.url && dash.secret),
    };
  }
  return {
    locked: false,
    keySet: Boolean(net.eventKey),
    tablets,
    tablet: { on: tabletConfig().on, code: authStatus().unlocked ? tabletConfig().code : '', links: authStatus().unlocked ? tabletLinks() : [], error: adminError },
    dashboardOn: Boolean(dash.url && dash.secret),
    keyId: net.eventKey ? keyId(net.eventKey) : '',
    eventKey: authStatus().unlocked ? net.eventKey : '',
    manualPeers: net.manualPeers,
    port: sync ? sync.port : null,
    peers,
    warnings,
    dashboardUrl: dash.url,
    dashboardSecretSet: Boolean(dashboard().secret),
    dashboardSkipped: !isPublic(event()),
    upload: uploader ? uploader.status : null,
    admin: { enabled: net.adminEnabled !== false, port: adminServer ? adminServer.port : null, error: adminError, urls: adminUrls() },
  };
}

// ---- radio -----------------------------------------------------------------
function rigView() {
  const cfg = rigConfig();
  return {
    enabled: cfg.enabled, make: cfg.make, port: cfg.port, baud: cfg.baud, address: cfg.address, wpm: cfg.wpm, follow: cfg.follow, breakIn: cfg.breakIn,
    model: rigState.model || (cfg.make === 'kenwood' ? 'Kenwood' : 'IC-7300'), voiceCount: rigState.voiceCount || 8,
    scan: rigState.scan || null,
    connected: rigState.connected, freqKhz: rigState.freqHz ? rigState.freqHz / 1000 : null, mode: rigState.mode,
    error: rigState.error, sending: rigState.sendingUntil > Date.now() || Boolean(speech && speech.show) || Boolean(preparing),
    // What the radio is keying, with each character's end time so the UI can follow along.
    sendQueue: [...(rigState.sendQueue || []), ...(speech && speech.show ? [{ ...speech.show, end: Math.max(speech.show.end, Date.now() + 200) }] : [])].filter((e) => e.end > Date.now()).map((e) => {
      if (e.kind === 'voice') return { ...e, label: (macros()[e.n - 1] || {}).label || '' };
      if (e.kind !== 'cw') return e;
      const tl = cwTimeline(e.text);
      const unitMs = 1200 / (Number(e.wpm) || 25);
      return { ...e, text: tl.text, charEnds: tl.ends.map((u) => Math.round(e.start + u * unitMs)) };
    }),
    now: Date.now(),
  };
}

function sendRigState() {
  if (win && !win.isDestroyed()) win.webContents.send('rig:state', rigView());
}

function onRigState(st) {
  const prev = rigState;
  rigState = st;
  if (prev.scan && !st.scan && st.connected) store.setMeta('cwscan', null); // all put back
  const cfg = rigConfig();
  if (cfg.follow && st.freqHz && (st.freqHz !== prev.freqHz || st.mode !== prev.mode)) {
    // Follow the radio: band from its frequency, mode from its mode.
    const me = station();
    const band = bandForFreq(st.freqHz / 1000, { general: isGeneral(event()) }) || me.band;
    // A wide scan listens in AM or FM, but the operator is still working CW.
    const mode = st.scan ? me.mode : loggerMode(st.mode, me.mode);
    if (band !== me.band || mode !== me.mode) { store.setMeta('station', { ...me, band, mode }); notifyRenderer(); }
  }
  sendRigState();
}

let fakeRadio = null;
async function connectRig() {
  clearTimeout(rigTimer);
  let keyed = false; // the link dropped before the last radio said it had stopped transmitting
  if (rig) { const old = rig; rig = null; await old.close().catch(() => {}); keyed = Boolean(old.transmitting); }
  if (shuttingDown) return;
  const cfg = rigConfig();
  if (!cfg.enabled || !cfg.port) { rigState = { connected: false, freqHz: null, mode: null, error: null, sendingUntil: 0 }; sendRigState(); return; }
  const kenwood = cfg.make === 'kenwood';
  const opts = { path: cfg.port, breakIn: cfg.breakIn || 'semi' };
  if (kenwood) opts.baudRate = Number(cfg.baud) || 'auto';
  else Object.assign(opts, { baudRate: Number(cfg.baud) || 19200, address: parseInt(cfg.address, 16) || 0x94 });
  if (cfg.port === 'FAKE' && process.env.N4JHC_FAKE_RIG) {
    // Development and tests only: a pretend IC-7300 or TS-590SG (test/ is not in installers).
    const { FakeIc7300 } = require('../../test/fake-ic7300');
    const { FakeKenwood } = require('../../test/fake-kenwood');
    const Fake = kenwood ? FakeKenwood : FakeIc7300;
    if (!(fakeRadio instanceof Fake)) fakeRadio = new Fake();
    global.fakeRadio = fakeRadio;
    opts.openPort = async (o) => fakeRadio.port(o);
  }
  const r = kenwood ? new KenwoodRig(opts) : new IcomRig(opts);
  r.on('state', (st) => { if (rig === r) onRigState(st); });
  rig = r;
  try {
    r.transmitting = keyed; // remembered until it has been told to stop
    await r.open();
    if (keyed) await r.ptt(false);
    await r.setWpm(cfg.wpm);
    const unfinished = store && store.getMeta('cwscan', null);
    if (unfinished && r.recoverScan) { await r.recoverScan(unfinished); if (store) store.setMeta('cwscan', null); }
  } catch {
    if (rig === r) onRigState(r.state);
  }
  if (rig !== r) return; // replaced, or the app is closing
  // Keep trying while the radio is unplugged or off.
  const watch = () => {
    rigTimer = setTimeout(() => {
      if (rig !== r) return;
      if (!r.state.connected) connectRig(); else watch();
    }, 5000);
  };
  watch();
}

// ---- WSJT-X ----------------------------------------------------------------
function wsjtxView() {
  const cfg = wsjtxConfig();
  const st = wsjtx ? wsjtx.state : { listening: false, error: null, lastHeard: 0, status: null };
  const heard = st.lastHeard && Date.now() - st.lastHeard < 35000;
  const status = heard ? st.status : null;
  const rules = rulesFor(event());
  const banned = rules.bannedModes || [];
  return {
    enabled: cfg.enabled, port: cfg.port, group: cfg.group, follow: cfg.follow,
    listening: st.listening, error: st.error, heard: Boolean(heard), lastHeard: st.lastHeard || 0, app: st.app || '', version: st.version || '',
    dialKhz: status ? status.dialKhz : null, mode: status ? status.mode : null,
    specialOp: status && status.specialOp != null ? SPECIAL_OPS[status.specialOp] || String(status.specialOp) : null,
    fieldDayMode: status && !isGeneral(event()) ? status.specialOp === FIELD_DAY_OP : null,
    eventBansWsjt: ['FT8', 'FT4'].every((m) => banned.includes(m)),
    contestName: rules.name,
    log: wsjtxLog,
  };
}

function wsjtxNote(res) {
  wsjtxLog = [{ at: Date.now(), text: res.text, kind: res.kind }, ...wsjtxLog].slice(0, 8);
  if (win && !win.isDestroyed()) win.webContents.send('wsjtx:event', { text: res.text, kind: res.kind });
}

function onWsjtxQso(q) {
  const rules = rulesFor(event());
  let res;
  try {
    res = logWsjtxQso(store, q, { station: station(), bannedModes: rules.bannedModes || [], contestName: rules.name, general: rules.scoring === 'none' });
  } catch (err) {
    res = { logged: false, kind: 'bad', text: `WSJT-X: ${q.call || 'a QSO'} was not logged: ${err.message}` };
  }
  if (res.duplicate) return;
  wsjtxNote(res);
  if (res.logged) { changed(); notifyRenderer(); }
}

function onWsjtxStatus(s) {
  const cfg = wsjtxConfig();
  // The radio's own CI-V link wins when it is connected and following.
  if (!cfg.follow || !s.dialKhz || (rigState.connected && rigConfig().follow)) return;
  const me = station();
  const band = bandForFreq(s.dialKhz, { general: isGeneral(event()) }) || me.band;
  const mode = MODES.some((m) => m.id === s.mode) ? s.mode : me.mode;
  if (band !== me.band || mode !== me.mode) { store.setMeta('station', { ...me, band, mode }); notifyRenderer(); }
}

async function applyWsjtx() {
  if (wsjtx) { wsjtx.stop(); wsjtx = null; }
  const cfg = wsjtxConfig();
  if (!cfg.enabled) return;
  const l = new WsjtxListener({ port: Number(process.env.N4JHC_WSJTX_PORT) || cfg.port, group: cfg.group });
  l.on('qso', onWsjtxQso);
  l.on('status', onWsjtxStatus);
  wsjtx = l;
  await l.start();
}

function macroContext(call) {
  const ev = event();
  const st = station();
  return { myCall: st.role === 'gota' && ev.gotaCall ? ev.gotaCall : ev.call, myClass: ev.class, mySection: ev.section, myPark: (ev.parks || []).join(' '), call: call ?? entryCall, operator: st.operator };
}

// During a wide scan the radio is in AM or FM, so nothing may be sent.
function requireNotScanning() {
  if (rigState.scan) throw new Error('Wide scan is on, so the radio can\'t send. Click a station, or stop the scan');
}

// F1-F8: CW text in CW, the radio's voice memory in phone.
async function runMacro(n, call) {
  requireNotScanning();
  const m = macros()[n - 1];
  if (!m) throw new Error('No such message');
  const group = (MODES.find((x) => x.id === station().mode) || {}).group;
  // With the radio's VOX doing the keying, synthesized voice needs no radio link.
  const voxOnly = group === 'PH' && voiceConfig().source === 'tts' && voiceConfig().ptt === 'vox';
  if (!voxOnly && (!rig || !rigState.connected)) throw new Error('No radio connected');
  if (group === 'CW') {
    const text = fillMacro(m.cw, macroContext(call));
    const ok = await rig.sendCw(text);
    if (!ok) throw new Error('The radio refused the CW: check it is in CW mode');
    return { sent: text, kind: 'cw' };
  }
  if (group === 'PH' && voiceConfig().source === 'tts') {
    const text = spokenText(m.say, macroContext(call), voiceConfig());
    await speak(text, `F${n} ${m.label}`);
    return { sent: text, kind: 'say' };
  }
  if (group === 'PH') {
    const { model, voiceCount } = rigView();
    if (n > voiceCount) throw new Error(`The ${model} has ${voiceCount} voice memories. Use synthesized voice for F${n} (Setup › Phone messages)`);
    const ok = await rig.playVoice(n);
    if (!ok) throw new Error(`The radio refused voice memory T${n}`);
    return { sent: `T${n}`, kind: 'voice' };
  }
  throw new Error('Messages work in CW and phone modes');
}

// Speak any text on the air (Stream Deck), with the same fill-ins as messages.
async function sayText(text) {
  requireNotScanning();
  const cfg = voiceConfig();
  if (cfg.ptt === 'civ' && (!rig || !rigState.connected)) throw new Error('No radio connected');
  const words = spokenText(String(text || '').slice(0, 300), macroContext(), cfg);
  await speak(words, 'Text');
  return words;
}

async function sendCwText(text) {
  requireNotScanning();
  if (!rig || !rigState.connected) throw new Error('No radio connected');
  const ok = await rig.sendCw(fillMacro(text, macroContext()));
  if (!ok) throw new Error('The radio refused the CW: check it is in CW mode');
  return true;
}

async function stopRig() {
  await stopSpeech();
  if (rig && rigState.connected) await rig.stopAll();
  return true;
}

// ---- synthesized voice ---------------------------------------------------------
// Render the words, key the radio, have the window play the sound into the
// radio's USB audio, and unkey when it finishes (or at the latest a few
// seconds after it should have). A new message replaces one still playing.
// The window reports playback errors (say, the radio's sound device is
// unplugged) itself, and the radio is unkeyed at once.
async function speak(text, label = '', { onAir = true } = {}) {
  const cfg = voiceConfig();
  if (!synth || !synth.available) throw new Error('This computer has no text to speech');
  if (!win || win.isDestroyed()) throw new Error('The logger window is closed');
  const run = ++speechRun;
  const stopped = () => { if (run !== speechRun) throw new Error('Message stopped'); };
  let clip;
  preparing = onAir ? run : 0;
  sendRigState();
  try {
    clip = await synth.synthesize(text, { voice: cfg.voice, rate: cfg.rate });
    stopped();
    await stopPlaying();
    stopped();
  } finally {
    if (preparing === run) { preparing = 0; sendRigState(); }
  }
  const useCiv = onAir && cfg.ptt === 'civ';
  if (useCiv) {
    if (!rig || !rigState.connected) throw new Error('No radio connected');
    const r = rig;
    keyingRun = run;
    const ok = await r.ptt(true);
    if (run !== speechRun) { // stopped meanwhile; a newer message that is already keying keeps the radio
      if (keyingRun === run) await r.ptt(false).catch(() => {});
      stopped();
    }
    if (!ok) throw new Error('The radio refused to transmit');
  }
  const id = ++speechSeq;
  let finish;
  const done = new Promise((r) => { finish = r; });
  // Hard limit so a lost "finished" message can never leave the radio keyed.
  const leadMs = useCiv ? Math.max(0, Math.min(1000, Number(cfg.leadMs) || 0)) : 0;
  const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), clip.durationMs + leadMs + 4000);
  speech = { id, finish, timer, ptt: useCiv };
  if (leadMs) await new Promise((r) => setTimeout(r, leadMs)); // let the radio switch to transmit
  if (!speech || speech.id !== id) throw new Error('Message stopped');
  if (onAir) speech.show = { kind: 'say', text, label, start: Date.now(), end: Date.now() + clip.durationMs };
  win.webContents.send('voice:play', { id, audio: clip.audio, sinkId: onAir ? cfg.outputId : '', sinkLabel: onAir ? cfg.outputLabel : '', volume: Math.max(0, Math.min(100, Number(cfg.volume) || 0)) / 100 });
  sendRigState();
  // Return as soon as it starts, so the operator can keep typing; unkey when it ends.
  done.then(() => { if (speech && speech.id === id) return endSpeech(); }).catch(() => {});
  return { id, durationMs: clip.durationMs };
}

async function endSpeech() {
  const s = speech;
  if (!s) return;
  speech = null;
  clearTimeout(s.timer);
  if (s.ptt && rig && rigState.connected) await rig.ptt(false).catch(() => {});
  sendRigState();
}

// Stop the message playing, and any still being prepared.
async function stopSpeech() {
  speechRun++;
  preparing = 0;
  await stopPlaying();
}

async function stopPlaying() {
  const s = speech;
  if (!s) return;
  if (win && !win.isDestroyed()) win.webContents.send('voice:stop', { id: s.id });
  s.finish({ ok: false, error: 'stopped' });
  await endSpeech();
}

// Render the messages that will likely be needed next, so pressing the key
// plays at once (the first render on Windows can take a second).
function prerenderSpeech(call) {
  clearTimeout(prerenderTimer);
  const cfg = voiceConfig();
  if (cfg.source !== 'tts' || !synth || !synth.available) return;
  prerenderTimer = setTimeout(async () => {
    const ctx = macroContext(call);
    const ms = macros();
    const which = call ? [5, 6, 3] : [1, 2, 3, 4, 7, 8];
    for (const n of which) {
      const m = ms[n - 1];
      if (!m || !m.say || (!call && /\{CALL\}/i.test(m.say))) continue;
      await synth.synthesize(spokenText(m.say, ctx, cfg), { voice: cfg.voice, rate: cfg.rate }).catch(() => {});
    }
  }, call ? 400 : 50);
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
  handle('qso:delete', (id) => { const ok = store.deleteQso(id, station()); changed(); return ok; });

  handle('settings:network', async (patch) => {
    requireUnlocked();
    const next = { ...network() };
    if (patch.eventKey !== undefined) next.eventKey = String(patch.eventKey).trim();
    if (patch.manualPeers !== undefined) {
      next.manualPeers = String(patch.manualPeers).split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    }
    if (patch.adminEnabled !== undefined) next.adminEnabled = Boolean(patch.adminEnabled);
    store.setMeta('network', next);
    sync.pullAll();
    await applyAdminServer();
    return networkState();
  });
  handle('settings:tablet', async (patch) => {
    requireUnlocked();
    const next = { ...tabletConfig() };
    if (patch.on !== undefined) next.on = Boolean(patch.on);
    if (patch.newCode || (next.on && !next.code)) next.code = newTabletCode();
    store.setShared('tablet', next);
    changed();
    await applyAdminServer();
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
  handle('rig:ports', async () => { const ports = await listPorts(); if (process.env.N4JHC_FAKE_RIG) ports.push({ path: 'FAKE', label: 'FAKE · pretend radio' }); return ports; });
  // Each station's own radio: operators set it up without the settings password.
  handle('settings:rig', async (patch) => {
    const next = { ...rigConfig() };
    if (patch.make !== undefined && patch.make !== next.make) {
      next.make = patch.make === 'kenwood' ? 'kenwood' : 'icom';
      next.baud = next.make === 'kenwood' ? 'auto' : 19200;
    }
    for (const k of ['enabled', 'port', 'baud', 'address', 'wpm', 'follow', 'breakIn']) if (patch[k] !== undefined) next[k] = patch[k];
    store.setMeta('rig', next);
    if (patch.wpm !== undefined && rig && rigState.connected && Object.keys(patch).length === 1) await rig.setWpm(next.wpm);
    else if (patch.breakIn !== undefined && rig && Object.keys(patch).length === 1) rig.breakIn = next.breakIn;
    else await connectRig();
    return rigView();
  });
  handle('settings:wsjtx', async (patch) => {
    const next = { ...wsjtxConfig() };
    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if (patch.follow !== undefined) next.follow = Boolean(patch.follow);
    if (patch.port !== undefined) {
      const port = Number(patch.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port should be a number from 1024 to 65535');
      if ([47811, 47812, 47813, 47820].includes(port)) throw new Error(`Port ${port} is used by the logger itself`);
      next.port = port;
    }
    if (patch.group !== undefined) {
      const g = String(patch.group).trim();
      if (g && !/^2(2[4-9]|3\d)\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(g)) throw new Error('Multicast group should look like 224.0.0.1, or leave it empty');
      next.group = g;
    }
    store.setMeta('wsjtx', next);
    await applyWsjtx();
    return wsjtxView();
  });
  handle('settings:cwread', (patch) => {
    const next = { ...cwReadConfig() };
    if (patch.enabled !== undefined) next.enabled = Boolean(patch.enabled);
    if (patch.inputId !== undefined) next.inputId = String(patch.inputId).slice(0, 300);
    if (patch.inputLabel !== undefined) next.inputLabel = String(patch.inputLabel).slice(0, 300);
    if (patch.pitch !== undefined) {
      const pitch = Number(patch.pitch);
      if (!(pitch >= 300 && pitch <= 1100)) throw new Error('CW pitch should be 300 to 1100 Hz');
      next.pitch = Math.round(pitch);
    }
    if (patch.scanKind !== undefined) next.scanKind = patch.scanKind === 'FM' ? 'FM' : 'AM';
    if (patch.ifFlipped !== undefined) next.ifFlipped = patch.ifFlipped === null ? null : Boolean(patch.ifFlipped);
    store.setMeta('cwread', next);
    notifyRenderer();
    return next;
  });
  // Wide scan: the radio sends its whole receive width over USB, and the logger
  // puts it back in CW afterwards. Only the operator starts, stops or tunes it.
  const scanRig = () => {
    if (!rig || !rigState.connected) throw new Error('No radio connected');
    if (!rig.startScan) throw new Error('Wide scan needs an Icom IC-7300');
    return rig;
  };
  handle('cwscan:start', async () => {
    const r = scanRig();
    if (station().mode !== 'CW') throw new Error('Set the mode to CW first');
    if (rigView().sending) throw new Error('Wait until the message has been sent, or press Esc');
    store.setMeta('cwread', { ...cwReadConfig(), enabled: true });
    await r.startScan(cwReadConfig().scanKind, (before) => store.setMeta('cwscan', before));
    notifyRenderer();
    return rigView();
  });
  handle('cwscan:stop', async () => { await scanRig().endScan(); return rigView(); });
  handle('cwscan:goto', async (khz) => {
    const r = scanRig();
    const hz = Math.round(Number(khz) * 1000);
    if (!bandForFreq(hz / 1000, { general: true })) throw new Error('That frequency is outside the bands');
    if (rigView().sending) throw new Error('Wait until the message has been sent, or press Esc');
    if (rigState.scan) await r.endScan({ freqHz: hz });
    else if (['CW', 'CW-R'].includes(rigState.mode)) await r.setFreq(hz);
    else throw new Error('Put the radio in CW first');
    return rigView();
  });
  // A small move while scanning, to see which way the signals shift.
  handle('cwscan:nudge', async (hz) => {
    const r = scanRig();
    if (!rigState.scan || !rigState.freqHz) throw new Error('No scan running');
    await r.setFreq(rigState.freqHz + Math.max(-500, Math.min(500, Math.round(Number(hz) || 0))));
    return rigState.freqHz;
  });
  // macOS asks the person once before an app may listen to a sound input.
  handle('audio:allow', async () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true));
  handle('rig:wpm', async (delta) => {
    // Speed up/down is an operating control, so it is not locked.
    const cfg = rigConfig();
    cfg.wpm = Math.max(6, Math.min(48, Number(cfg.wpm) + Number(delta)));
    store.setMeta('rig', cfg);
    if (rig && rigState.connected) await rig.setWpm(cfg.wpm);
    sendRigState();
    return cfg.wpm;
  });
  handle('rig:macro', (n, call) => runMacro(Number(n), call));
  handle('rig:cw', (text) => sendCwText(text));
  handle('rig:stop', () => stopRig());
  handle('entry:call', (call) => {
    const next = String(call || '').toUpperCase();
    if (next !== entryCall && /^[A-Z0-9/]{3,}$/.test(next)) prerenderSpeech(next);
    entryCall = next;
    return true;
  });
  // Synthesized voice: each station's own setup, no settings password needed.
  handle('settings:voice', (patch) => {
    const next = { ...voiceConfig() };
    if (patch.source !== undefined) next.source = patch.source === 'tts' ? 'tts' : 'memory';
    if (patch.voice !== undefined) next.voice = String(patch.voice).slice(0, 200);
    if (patch.rate !== undefined) next.rate = Math.max(-10, Math.min(10, Math.round(Number(patch.rate) || 0)));
    if (patch.volume !== undefined) next.volume = Math.max(0, Math.min(100, Math.round(Number(patch.volume) || 0)));
    if (patch.outputId !== undefined) next.outputId = String(patch.outputId).slice(0, 300);
    if (patch.outputLabel !== undefined) next.outputLabel = String(patch.outputLabel).slice(0, 300);
    if (patch.ptt !== undefined) next.ptt = patch.ptt === 'vox' ? 'vox' : 'civ';
    if (patch.leadMs !== undefined) next.leadMs = Math.max(0, Math.min(1000, Math.round(Number(patch.leadMs) || 0)));
    if (patch.phonetic !== undefined) next.phonetic = Boolean(patch.phonetic);
    if (patch.sectionNames !== undefined) next.sectionNames = Boolean(patch.sectionNames);
    store.setMeta('voice', next);
    prerenderSpeech('');
    notifyRenderer();
    return voiceView();
  });
  handle('voice:say', (text) => sayText(text));
  handle('voice:voices', async () => (synth ? synth.voices().catch(() => []) : []));
  // Natural (neural) voices: downloaded once per station, then offline.
  handle('voice:neuralDownload', (id) => {
    const neural = synth && synth.neural;
    if (!neural || !neural.available) throw new Error('Natural voices are not available on this computer');
    let lastSent = 0;
    neural.download(String(id), (p) => {
      const now = Date.now();
      if (!p.done && !p.error && now - lastSent < 500) return;
      lastSent = now;
      if (p.done && !voiceConfig().voice.startsWith('neural:')) {
        // The first natural voice downloaded becomes this station's voice.
        store.setMeta('voice', { ...voiceConfig(), voice: `neural:${id}` });
        prerenderSpeech('');
      }
      notifyRenderer();
    }).catch(() => {});
    notifyRenderer();
    return true;
  });
  handle('voice:neuralRemove', (id) => {
    const neural = synth && synth.neural;
    if (!neural) return false;
    neural.remove(String(id));
    if (voiceConfig().voice === `neural:${id}`) store.setMeta('voice', { ...voiceConfig(), voice: '' });
    notifyRenderer();
    return true;
  });
  handle('voice:done', (id, info) => { if (speech && speech.id === Number(id)) speech.finish(info || { ok: true }); return true; });
  // Hear a message on this computer's own speakers, without transmitting.
  handle('voice:preview', async (n) => {
    const m = macros()[Number(n) - 1];
    const text = m ? spokenText(m.say, macroContext(), voiceConfig()) : 'This is a test of the voice keyer.';
    await speak(text, m ? `F${n} ${m.label}` : 'Test', { onAir: false });
    return text;
  });
  handle('macros:set', (list) => {
    requireUnlocked();
    const clean = defaultMacros().map((d, i) => ({ key: d.key, label: String(list[i]?.label ?? d.label).slice(0, 12), cw: String(list[i]?.cw ?? d.cw).slice(0, 120), voice: String(list[i]?.voice ?? d.voice).slice(0, 30), say: String(list[i]?.say ?? d.say).slice(0, 160) }));
    store.setShared(macrosKey(), clean);
    changed();
    return clean;
  });

  handle('upload:now', async () => { requireUnlocked(); await uploader.tick(); return networkState(); });
  handle('admin:open', async () => {
    requireUnlocked();
    if (!adminServer || network().adminEnabled === false) throw new Error('The admin dashboard is off on this station');
    await shell.openExternal(`http://127.0.0.1:${adminServer.port}/`);
    return true;
  });
  handle('ready:get', () => readiness());
  handle('ready:recheck', async () => { await runUpdateCheck(true); return readiness(); });
  // Take a station that isn't coming off the Ready check. It is listed again if it comes back.
  handle('ready:remove', (id) => {
    const known = rememberStations();
    store.setMeta('known_stations', { ...known, [id]: { name: '', lastSeen: 0, ...known[id], removedAt: Date.now() } });
    return readiness();
  });
  handle('check:get', () => logCheck());
  handle('check:accept', (key, on) => {
    const name = `logok:${eventIdFor(event())}:${key}`;
    if (on) store.setShared(name, { by: station().operator, at: Date.now() });
    else if (store.getShared(name)) store.setShared(name, false);
    changed();
    return logCheck();
  });
  handle('call:check', (call, band, modeGroup) => store.checkCall(call, band, modeGroup, station().role));
  handle('section:suggest', (text) => suggestSections(text));

  handle('park:add', (call) => store.park(call));
  handle('park:take', (slot) => store.unpark(slot));

  // Start a special event's log and switch every station to it.
  handle('event:create', ({ name, call } = {}) => {
    requireUnlocked();
    const rec = { name: cleanEventName(name), call: cleanEventCall(call), section: '', created: Date.now() };
    const id = specialEventId(rec.name, crypto.randomBytes(3).toString('hex'));
    store.setShared(`special:${id}`, rec);
    store.setShared('event', { ...storedEvent(), contest: 'GENERAL', special: id, chosen: pickedNow() });
    changed();
    return event();
  });
  // Start a Parks on the Air log: a special event that knows our park numbers.
  handle('event:createPota', ({ call, parks, state: ourState } = {}) => {
    requireUnlocked();
    const ours = cleanParks(parks);
    const rec = { type: 'pota', name: `POTA ${ours.join(' ')} ${new Date().toISOString().slice(0, 10)}`.slice(0, 60), call: cleanEventCall(call), section: cleanState(ourState), parks: ours, created: Date.now() };
    const id = specialEventId(`POTA ${ours[0]}`, crypto.randomBytes(3).toString('hex'));
    store.setShared(`special:${id}`, rec);
    store.setShared('event', { ...storedEvent(), contest: 'GENERAL', special: id, chosen: pickedNow() });
    changed();
    return event();
  });
  handle('settings:event', (patch) => {
    requireUnlocked();
    const cur = storedEvent();
    if (patch.contest === 'GENERAL') {
      const special = patch.special || GENERAL_ID;
      if (special !== GENERAL_ID && !shared(`special:${special}`, null)) throw new Error('That special event is not on this station yet');
      store.setShared('event', { ...cur, contest: 'GENERAL', special, chosen: pickedNow() });
      changed();
      return event();
    }
    if (patch.contest === undefined && isGeneral(cur)) {
      const next = { ...specialEvent(eventIdFor(cur)) };
      if (patch.name !== undefined) next.name = cleanEventName(patch.name);
      if (patch.call !== undefined) next.call = cleanEventCall(patch.call);
      if (patch.section !== undefined) next.section = next.type === 'pota' ? cleanState(patch.section) : String(patch.section).trim().toUpperCase().slice(0, 10);
      if (patch.parks !== undefined && next.type === 'pota') next.parks = cleanParks(patch.parks);
      store.setShared(`special:${eventIdFor(cur)}`, next);
      changed();
      return event();
    }
    const next = { ...cur, ...patch };
    delete next.special;
    if (patch.contest !== undefined || patch.year !== undefined) {
      next.chosen = pickedNow();
      next.year = Number(next.year) || DEFAULT_YEAR;
      const rules = rulesFor(next);
      // Keep the class letter and power valid for the new contest.
      const m = /^(\d{1,2})[A-Z]$/.exec(String(next.class || '').toUpperCase());
      if (m && !rules.classLetters.includes(next.class.slice(-1).toUpperCase())) next.class = m[1] + (rules.contest === 'WFD' ? 'O' : 'A');
      if (!rules.power.some((p) => p.id === next.power)) next.power = 'low';
    }
    store.setShared('event', next);
    changed();
    return event();
  });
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
    store.setSharedEntry('operators', call, { call, name: String(op.name || '').trim(), license });
    store.setShared('operators', operators());
    changed();
    return operators();
  });
  handle('ops:remove', (callsign) => {
    requireUnlocked();
    store.setSharedEntry('operators', normalizeCall(callsign), null);
    store.setShared('operators', operators());
    changed();
    return operators();
  });
  handle('freq:check', (khz, band, modeGroup) => {
    const op = operators().find((o) => o.call === station().operator);
    return checkFrequency(khz, { general: isGeneral(event()), band, modeGroup, license: op ? op.license : undefined });
  });
  // Bonus claims and proof notes change the claimed score, so they need the
  // settings password like the rest of the event setup.
  handle('bonus:set', (id, value) => {
    requireUnlocked();
    store.setSharedEntry('bonuses', id, value);
    store.setShared('bonuses', claims());
    changed();
    return claims();
  });

  handle('bonus:note', (id, text) => {
    requireUnlocked();
    store.setSharedEntry('bonus_notes', id, String(text || '').trim().slice(0, 500));
    store.setShared('bonus_notes', bonusNotes());
    changed();
    return bonusNotes();
  });
  handle('summary:export', async () => {
    const ev = event();
    const r = await dialog.showSaveDialog(win, { defaultPath: `${fileCall(ev)}-field-day-summary.html`, filters: [{ name: 'Web page', extensions: ['html'] }] });
    if (r.canceled || !r.filePath) return null;
    const sum = buildSummary({ qsos: store.allQsos(), event: ev, claims: claims(), notes: bonusNotes(), operators: operators(), version: app.getVersion() });
    writeAtomic(r.filePath, sum.html);
    shell.openPath(r.filePath); // opens in the browser, ready to print or save as PDF
    return { file: r.filePath, warnings: sum.warnings };
  });
  // The website post is a folder with index.md and its pictures. An earlier recap
  // may have been edited by hand, so never write into a folder that exists.
  handle('recap:export', async () => {
    const recap = buildRecap({ qsos: store.allQsos(), event: event(), claims: claims(), operators: operators() });
    const r = await dialog.showOpenDialog(win, { title: 'Where should the recap folder go?', buttonLabel: 'Save recap here', properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('documents') });
    if (r.canceled || !r.filePaths[0]) return null;
    let dir = path.join(r.filePaths[0], recap.slug);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(r.filePaths[0], `${recap.slug}-${n}`);
    if (recap.mapFile) writeAtomic(path.join(dir, recap.mapFile), sectionMapSvg(readSectionShapes(), recap.sections));
    const file = path.join(dir, 'index.md');
    writeAtomic(file, recap.markdown);
    shell.showItemInFolder(file);
    return { dir, warnings: recap.warnings };
  });
  handle('print:count', (options) => countPrint(store.allQsos(), event(), options || {}));
  handle('print:save', async (kind, options) => {
    const print = Object.hasOwn(PRINTS, kind) ? PRINTS[kind] : null;
    if (!print) throw new Error('Unknown page to print');
    const ev = event();
    const html = print.build({ qsos: store.allQsos(), event: ev, options: options || {} });
    const r = await dialog.showSaveDialog(win, { defaultPath: `${fileCall(ev)}-${fileSlug(ev)}-${print.name}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    const pdf = await htmlToPdf(html, print.pdf);
    try {
      writeAtomic(r.filePath, pdf);
    } catch (err) {
      fs.rmSync(`${r.filePath}.tmp`, { force: true });
      if (['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw new Error(`Could not save ${path.basename(r.filePath)}. If it is open, close it and try again.`);
      throw err;
    }
    shell.openPath(r.filePath); // opens in the PDF viewer, ready to print
    return r.filePath;
  });
  // Find any QSO in the whole log, not just the recent ones, to edit or delete it.
  handle('qso:search', (text) => {
    if (!String(text || '').trim()) return [];
    const all = store.allQsos();
    const dupes = findDupes(all);
    return all.filter((q) => matchesText(q, text)).reverse().slice(0, 300).map((q) => ({ ...q, dupe: dupes.has(q.id) }));
  });
  handle('window:needed', () => { openNeededWindow(); return true; });
  handle('window:visitor', () => { openVisitorWindow(); return true; });
  handle('visitor:get', () => ({
    ...buildVisitor({ event: event(), stats: fullStats(), recent: store.recent(40), peers: sync ? sync.peerList() : [] }),
    theme: station().theme,
  }));
  handle('visitor:map', () => sectionMapShapes(readSectionShapes()));
  handle('power:get', ({ pct, minutes } = {}) => {
    battery = { ...battery, pct: Number.isFinite(pct) ? pct : null, minutes: Number.isFinite(minutes) ? minutes : null };
    return currentPower();
  });
  handle('power:dismiss', () => { battery.dismissed = currentPower()?.stage || null; return currentPower(); });
  handle('update:check', () => runUpdateCheck(true));
  handle('update:install', () => {
    if (!autoUpdater || !autoState || autoState.status !== 'downloaded') throw new Error('No update is ready to install');
    runBackup();
    setImmediate(() => autoUpdater.quitAndInstall(false, true)); // installs, then starts the new version
    return true;
  });
  handle('update:setInstallOnQuit', (on) => {
    store.setMeta('update_install_on_quit', Boolean(on));
    if (autoUpdater) autoUpdater.autoInstallOnAppQuit = Boolean(on);
    return updateView();
  });
  handle('update:dismiss', (version) => { store.setMeta('update_dismissed', String(version || '')); return updateView(); });
  handle('update:setChecks', (on) => { store.setMeta('update_checks', Boolean(on)); if (on) runUpdateCheck(); return updateView(); });
  handle('update:open', async () => {
    const url = updateInfo && updateInfo.url.startsWith(`https://github.com/${REPO}/releases/`) ? updateInfo.url : `https://github.com/${REPO}/releases/latest`;
    await shell.openExternal(url);
    return true;
  });
  ipcMain.handle('window:fullscreen', (e, on) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (w) w.setFullScreen(on === undefined ? !w.isFullScreen() : Boolean(on));
    return { ok: true, value: w ? w.isFullScreen() : false };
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
    const r = await dialog.showSaveDialog(win, { defaultPath: `${fileCall(ev)}-${fileSlug(ev)}.adi`, filters: [{ name: 'ADIF', extensions: ['adi'] }] });
    if (r.canceled || !r.filePath) return null;
    writeAtomic(r.filePath, toAdif(store.allQsos(), ev, { version: app.getVersion() }));
    return r.filePath;
  });
  // One file per park we are in. With several, the operator picks a folder; an
  // earlier file there is never written over.
  handle('export:pota', async () => {
    const ev = event();
    if (!isPota(ev)) throw new Error('This is not a Parks on the Air log');
    const qsos = store.allQsos();
    const files = toPotaFiles(qsos, ev, { version: app.getVersion() });
    if (!files.length) throw new Error('No contacts to export yet');
    const saved = [];
    if (files.length === 1) {
      const r = await dialog.showSaveDialog(win, { defaultPath: files[0].name, filters: [{ name: 'ADIF', extensions: ['adi'] }] });
      if (r.canceled || !r.filePath) return null;
      writeAtomic(r.filePath, files[0].text);
      saved.push(r.filePath);
    } else {
      const r = await dialog.showOpenDialog(win, { title: `Where should the ${files.length} park files go?`, buttonLabel: 'Save files here', properties: ['openDirectory', 'createDirectory'], defaultPath: app.getPath('documents') });
      if (r.canceled || !r.filePaths[0]) return null;
      for (const f of files) {
        let file = path.join(r.filePaths[0], f.name);
        for (let n = 2; fs.existsSync(file); n++) file = path.join(r.filePaths[0], f.name.replace(/\.adi$/, `-${n}.adi`));
        writeAtomic(file, f.text);
        saved.push(file);
      }
    }
    shell.showItemInFolder(saved[0]);
    const noOperator = qsos.filter((q) => !q.operator).length;
    const short = potaStats(qsos).days.filter((d) => d.counted < CONTACTS_NEEDED).map((d) => d.date);
    return { files: saved, noOperator, short };
  });
  handle('export:cabrillo', async () => {
    const ev = event();
    if (isGeneral(ev)) throw new Error('Cabrillo is for contests. Export ADIF for this log.');
    const r = await dialog.showSaveDialog(win, { defaultPath: `${fileCall(ev)}-field-day.log`, filters: [{ name: 'Cabrillo', extensions: ['log', 'cbr'] }] });
    if (r.canceled || !r.filePath) return null;
    writeAtomic(r.filePath, toCabrillo(store.allQsos(), ev, claims(), { createdBy: `N4JHC Logger ${app.getVersion()}` }));
    return r.filePath;
  });

  // Map shapes ship inside the app, so the map works with no internet.
  handle('geo:get', () => readSectionShapes());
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
  // Closing the logger closes the visitor screen too, or it would keep the app running.
  win.on('closed', () => { if (visitorWin && !visitorWin.isDestroyed()) visitorWin.close(); });
}

// A second window with only the needed sections in big type, for another
// screen or a TV the whole tent can see.
let neededWin = null;
function openNeededWindow() {
  if (neededWin && !neededWin.isDestroyed()) { neededWin.focus(); return; }
  neededWin = new BrowserWindow({
    width: 1200, height: 800, title: 'Needed sections', backgroundColor: '#ffffff',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  neededWin.removeMenu();
  neededWin.loadFile(path.join(ROOT, 'src', 'renderer', 'needed.html'));
  neededWin.on('closed', () => { neededWin = null; });
}

// The visitor screen: map, score, rate and latest contacts, full screen. It goes
// on a second screen (a TV, say) when one is connected, and keeps the display awake.
let visitorWin = null;
function openVisitorWindow() {
  if (visitorWin && !visitorWin.isDestroyed()) { visitorWin.focus(); return; }
  const here = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  const { workArea } = screen.getAllDisplays().find((d) => d.id !== here.id) || here;
  visitorWin = new BrowserWindow({
    x: workArea.x, y: workArea.y, width: workArea.width, height: workArea.height,
    title: 'Visitor screen', backgroundColor: '#ffffff', fullscreen: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  visitorWin.removeMenu();
  visitorWin.loadFile(path.join(ROOT, 'src', 'renderer', 'visitor.html'));
  const awake = powerSaveBlocker.start('prevent-display-sleep');
  visitorWin.on('closed', () => { visitorWin = null; powerSaveBlocker.stop(awake); });
}

// Opened a second time on this computer: show the one already running, so two
// don't write to one log. A development copy on its own log (N4JHC_DB) may run beside it.
const onlyOne = Boolean(process.env.N4JHC_DB) || app.requestSingleInstanceLock();
if (!onlyOne) app.quit();
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app.whenReady().then(() => {
  if (!onlyOne) return;
  dbFile = process.env.N4JHC_DB || path.join(app.getPath('userData'), 'n4jhc-log.sqlite');
  store = new LogStore(dbFile, { machine: machineMark() });
  store.setEventContext(eventContext);
  synth = new Synthesizer({ cacheDir: path.join(app.getPath('userData'), 'voice-cache'), neural: new NeuralVoices({ dir: path.join(app.getPath('userData'), 'voices') }) });
  tablet = new Tablet({
    store, config: tabletConfig, eventInfo: tabletEventInfo, others: onAirExcept, hosts: tabletHosts,
    onChange: () => { changed(); notifyRenderer(); },
    staticDir: path.join(ROOT, 'src', 'tablet'),
  });
  registerIpc();
  sync = new SyncNode({
    store,
    getConfig: () => network(),
    stationInfo: () => { const st = station(); return { name: st.name, operator: st.operator, band: st.band, mode: st.mode, role: st.role, display: displayOnly(), tabletPort: tabletConfig().on && adminServer ? adminServer.port : null, tablets: tablet.inUse() }; },
    statusInfo: () => localStatus(),
    port: Number(process.env.N4JHC_SYNC_PORT) || 47812,
    udpPort: Number(process.env.N4JHC_UDP_PORT) || 47811,
  });
  sync.on('changed', ({ sharedChanged } = {}) => {
    uploader.nudge();
    notifyRenderer();
    if (sharedChanged) applyAdminServer(); // tablet logging turned on or off on another station
  });
  sync.on('error', (err) => console.error('sync:', err.message));
  sync.start().catch((err) => console.error('sync failed to start:', err.message));
  uploader = new Uploader({
    store,
    getConfig: () => {
      const ev = event();
      // Picked before the logger kept track of when: go by the last change to the event settings.
      const chosen = ev.chosen || Math.floor(LogStore.revOf((store.getMeta('shared:event') || {}).version || '0') / 1000);
      return { ...dashboard(), event: ev, chosen, station: station(), stats: buildStats(store.allQsos(), ev, claims()) };
    },
  });
  uploader.start();
  createWindow();
  watchPower();
  setupAutoUpdater();
  setTimeout(() => runUpdateCheck().catch(() => {}), 20000);
  setInterval(() => runUpdateCheck().catch(() => {}), UPDATE_EVERY_MS);
  connectRig();
  prerenderSpeech('');
  applyWsjtx().catch((err) => console.error('wsjtx:', err.message));
  setInterval(() => { if (rigState.sendingUntil && rigState.sendingUntil < Date.now()) { rigState = { ...rigState, sendingUntil: 0, sendQueue: [] }; sendRigState(); } }, 500);
  startControlServer({
    port: Number(process.env.N4JHC_CONTROL_PORT) || 47820,
    token: () => controlToken(),
    actions: {
      macro: (n) => runMacro(n),
      voice: async (n) => { if (!rig || !rigState.connected) throw new Error('No radio connected'); requireNotScanning(); return rig.playVoice(n); },
      cw: (text) => sendCwText(text),
      say: (text) => sayText(text),
      stop: () => stopRig(),
      state: () => ({ rig: rigView(), station: station(), call: entryCall }),
    },
  }).then((srv) => { controlServer = srv; }).catch((err) => console.error('control server:', err.message));
  backupTimer = setInterval(runBackup, BACKUP_EVERY_MS);
  sampleCpu();
  setInterval(sampleCpu, 5000);
  setInterval(rememberStations, 30000);
  applyAdminServer();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let shuttingDown = false;
let unkeying = null; // set while the radio is told to stop transmitting

// The log closes here, so nothing that runs later may use it: an error thrown
// while quitting opens an error box that keeps the app from closing.
app.on('before-quit', () => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(backupTimer);
  if (uploader) uploader.stop();
  speechRun++;
  if (speech) { clearTimeout(speech.timer); speech = null; }
  clearTimeout(rigTimer);
  if (rig) {
    const r = rig;
    rig = null; // its last events, such as the port closing, are ignored
    rigState = { connected: false, freqHz: null, mode: null, error: null, sendingUntil: 0 };
    const closed = r.close().catch(() => {});
    if (r.transmitting || r.scan) unkeying = closed;
  }
  if (synth) synth.close();
  if (wsjtx) wsjtx.stop();
  if (controlServer) controlServer.close();
  if (adminServer) adminServer.close();
  if (sync) sync.stop();
  if (store && autoUpdater && installHeld()) autoUpdater.autoInstallOnAppQuit = false;
  if (store) { runBackup(); store.close(); store = null; }
});

// Hold the exit just long enough for the radio to stop transmitting.
app.on('will-quit', (e) => {
  if (!unkeying) return;
  e.preventDefault();
  const limit = new Promise((r) => setTimeout(r, 3500));
  Promise.race([unkeying, limit]).then(() => { unkeying = null; app.quit(); });
});
