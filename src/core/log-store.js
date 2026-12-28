'use strict';

const crypto = require('node:crypto');
const { openDatabase, transaction } = require('./sqlite');
const { normalizeCall, looksLikeCall } = require('./callsign');
const { getBand, getMode } = require('./bands');
const { resolveSection } = require('./sections');
const { parseClass } = require('./rules');
const { findDupes } = require('./scoring');
const { normalizeState } = require('./states');
const { buildHistory } = require('./history');
const { parseParks, homePrefix } = require('./parks');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

-- Append-only change log. Every new QSO, edit and delete is one row. Peers
-- sync by swapping the rows the other lacks (step 3), keyed by origin + seq.
CREATE TABLE IF NOT EXISTS changes (
  id          TEXT PRIMARY KEY,
  origin      TEXT NOT NULL,
  seq         INTEGER NOT NULL,
  version     TEXT NOT NULL,
  op          TEXT NOT NULL,
  qso_id      TEXT NOT NULL,
  body        TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  UNIQUE (origin, seq)
);

-- Current state of each QSO, rebuilt from changes: the highest version wins.
CREATE TABLE IF NOT EXISTS qsos (
  id           TEXT PRIMARY KEY,
  call         TEXT NOT NULL,
  band         TEXT NOT NULL,
  mode         TEXT NOT NULL,
  mode_group   TEXT NOT NULL,
  class        TEXT NOT NULL,
  section      TEXT NOT NULL,
  freq_khz     REAL,
  ts           TEXT NOT NULL,
  ts_epoch     INTEGER NOT NULL,
  operator     TEXT NOT NULL DEFAULT '',
  station_id   TEXT NOT NULL,
  station_name TEXT NOT NULL DEFAULT '',
  role         TEXT NOT NULL DEFAULT 'main',
  deleted      INTEGER NOT NULL DEFAULT 0,
  version      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_qsos_call ON qsos(call);
CREATE INDEX IF NOT EXISTS idx_qsos_key ON qsos(call, band, mode_group);
CREATE INDEX IF NOT EXISTS idx_qsos_ts ON qsos(ts_epoch);

-- Parked calls are this station's alone and never sync.
CREATE TABLE IF NOT EXISTS parked (
  slot      INTEGER PRIMARY KEY,
  call      TEXT NOT NULL,
  parked_at INTEGER NOT NULL
);
`;

// Details of a general or special event contact. All optional; contests leave them empty.
// their_parks: the parks the other station is in, "US-0008,US-1234" (Parks on the Air).
const GENERAL_FIELDS = ['rst_sent', 'rst_rcvd', 'name', 'qth', 'state', 'grid', 'notes', 'their_parks'];

const PARK_SLOTS = 9;
const PARK_TTL_MS = 30 * 60 * 1000;

class ValidationError extends Error {
  constructor(field, message) {
    super(message);
    this.name = 'ValidationError';
    this.field = field;
  }
}

// A corrected contact time as typed, "2027-01-23 18:05" UTC, to milliseconds.
// The minute it already had keeps its seconds.
function parseUtcTime(text, current) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T]+(\d{1,2}):?(\d{2})\s*Z?$/i.exec(String(text || '').trim());
  const [y, mo, d, h, mi] = m ? m.slice(1).map(Number) : [];
  const ms = m ? Date.UTC(y, mo - 1, d, h, mi) : NaN;
  const back = new Date(ms);
  // Date.UTC rolls 31 February into March; a real time comes back unchanged.
  if (!m || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || back.getUTCHours() !== h || back.getUTCMinutes() !== mi) {
    throw new ValidationError('time', 'Time should look like 2027-01-23 18:05 (UTC)');
  }
  return ms === Math.floor(current / 60000) * 60000 ? current : ms;
}

class LogStore {
  // file: path to the SQLite file, or ':memory:'. now: clock, swappable in tests.
  // machine: something that tells this computer from others, null if unknown.
  constructor(file, { now = () => Date.now(), machine = null } = {}) {
    this.db = openDatabase(file);
    this.db.exec(SCHEMA);
    // Added later: which event (FD2027, WFD2027) each QSO belongs to. '' = logged
    // before events existed, counted as ARRL Field Day.
    if (!this.db.prepare('PRAGMA table_info(qsos)').all().some((c) => c.name === 'event')) {
      this.db.exec("ALTER TABLE qsos ADD COLUMN event TEXT NOT NULL DEFAULT ''");
    }
    this._addGeneralFields();
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_qsos_event ON qsos(event)');
    this.now = now;
    this.eventCtx = null; // { id, general, parks, classLetters, classHelp, extraSections }; null = every QSO, A-F classes
    this.stationId = this.getMeta('station_id');
    if (!this.stationId) {
      this.stationId = crypto.randomUUID();
      this.setMeta('station_id', this.stationId);
    }
    // The log was copied here from another computer. Two stations with one id would
    // number their contacts alike, and others would miss some, so this one gets its own.
    this.copied = false;
    if (machine) {
      const was = this.getMeta('machine');
      this.copied = Boolean(was) && was !== machine;
      if (this.copied) this._newStationId();
      if (was !== machine) this.setMeta('machine', machine);
    }
    this._lastMs = 0;
    this._counter = 0;
    // Carry on from the newest version already here, so a change made after a
    // restart with a slow clock still counts as newer than what it changes.
    const newest = this.db.prepare('SELECT MAX(version) AS v FROM changes').get();
    if (newest && newest.v) this._observeVersion(newest.v);
    for (const rec of Object.values(this.sharedSnapshot())) if (rec && rec.version) this._observeVersion(rec.version);
  }

  _newStationId() {
    this.stationId = crypto.randomUUID();
    this.setMeta('station_id', this.stationId);
  }

  // Sync found this station's id in use by another copy of the log, or changes
  // under it that this log never made (it was put back from a backup). Numbers may
  // already have been used twice, so take a new id and hand out everything this
  // station ever logged again under it. Contacts keep their ids and versions, so
  // stations that have them see no difference.
  splitIdentity() {
    const old = this.stationId;
    transaction(this.db, () => {
      this._newStationId();
      this.db.prepare('UPDATE changes SET id = lower(hex(randomblob(16))), origin = ? WHERE origin = ?').run(this.stationId, old);
      this.setMeta('former_ids', [...this.getMeta('former_ids', []), old].slice(-20));
      this.db.prepare("DELETE FROM meta WHERE k = 'upload_state'").run(); // counted under the old id
    });
    return old;
  }

  // Added with general logging. A station that synced such contacts while still on
  // an older version kept them whole in its change log, so fill them in from there.
  _addGeneralFields() {
    const have = new Set(this.db.prepare('PRAGMA table_info(qsos)').all().map((c) => c.name));
    const missing = GENERAL_FIELDS.filter((f) => !have.has(f));
    if (!missing.length) return;
    transaction(this.db, () => {
      for (const f of missing) this.db.exec(`ALTER TABLE qsos ADD COLUMN ${f} TEXT NOT NULL DEFAULT ''`);
      const rows = this.db.prepare(`SELECT c.qso_id, c.body FROM changes c JOIN qsos q ON q.id = c.qso_id AND q.version = c.version
                                    WHERE c.op = 'upsert' AND c.body LIKE '%"rst_sent"%'`).all();
      const set = this.db.prepare(`UPDATE qsos SET ${GENERAL_FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`);
      for (const r of rows) {
        const b = JSON.parse(r.body);
        set.run(...GENERAL_FIELDS.map((f) => b[f] || ''), r.qso_id);
      }
    });
  }

  close() {
    this.db.close();
  }

  // ---- meta -------------------------------------------------------------
  getMeta(key, fallback = null) {
    const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get(key);
    if (!row) return fallback;
    try { return JSON.parse(row.v); } catch { return fallback; }
  }

  setMeta(key, value) {
    this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
      .run(key, JSON.stringify(value));
  }

  // ---- shared settings -------------------------------------------------
  // Settings every station must agree on (event, operators, bonuses, the
  // settings password, the dashboard link). Each carries a version; sync keeps
  // the highest, so the last change made on any station wins everywhere.
  getShared(name, fallback = null) {
    const rec = this.getMeta('shared:' + name, null);
    return rec ? rec.value : fallback;
  }

  setShared(name, value) {
    const rec = { value, version: this._nextVersion() };
    this.setMeta('shared:' + name, rec);
    return rec;
  }

  // Apply a shared setting from a peer. Returns true if it replaced ours.
  applyShared(name, rec) {
    if (!rec || typeof rec.version !== 'string') return false;
    const cur = this.getMeta('shared:' + name, null);
    if (cur && cur.version >= rec.version) return false;
    this._observeVersion(rec.version);
    this.setMeta('shared:' + name, { value: rec.value, version: rec.version });
    return true;
  }

  // Every shared setting whose name starts with prefix, by the rest of the name.
  sharedWithPrefix(prefix) {
    const hits = Object.entries(this.sharedSnapshot()).filter(([k, rec]) => k.startsWith(prefix) && rec.value);
    return Object.fromEntries(hits.map(([k, rec]) => [k.slice(prefix.length), rec.value]));
  }

  // A shared list kept one entry at a time, so two stations changing different
  // entries at once both count. The whole list is saved as well, for stations on
  // versions before this and for lists made by them.
  getSharedMap(name, base = this.getShared(name) || {}) {
    const out = { ...base };
    for (const [k, rec] of Object.entries(this.sharedSnapshot())) {
      if (!k.startsWith(name + ':')) continue;
      const key = k.slice(name.length + 1);
      if (rec.value) out[key] = rec.value;
      else delete out[key];
    }
    return out;
  }

  // value: null or empty takes the entry out.
  setSharedEntry(name, key, value) {
    this.setShared(`${name}:${key}`, value || null);
  }

  sharedSnapshot() {
    const rows = this.db.prepare("SELECT k, v FROM meta WHERE k LIKE 'shared:%'").all();
    return Object.fromEntries(rows.map((r) => [r.k.slice(7), JSON.parse(r.v)]));
  }

  // ---- versions ---------------------------------------------------------
  // Hybrid clock: wall time in ms, a counter to break ties within one ms, and
  // the station id so two stations never mint the same version. Strings sort
  // in time order, so "highest version wins" is a plain string compare.
  _nextVersion() {
    const ms = Math.max(this.now(), this._lastMs);
    if (ms === this._lastMs) this._counter += 1;
    else { this._lastMs = ms; this._counter = 0; }
    return `${String(ms).padStart(15, '0')}.${String(this._counter).padStart(4, '0')}.${this.stationId}`;
  }

  // The dashboard wants an integer revision: milliseconds x 1000 + counter.
  static revOf(version) {
    const [ms, counter] = String(version).split('.');
    return Number(ms) * 1000 + Number(counter || 0);
  }

  _observeVersion(version) {
    const [ms, counter] = String(version).split('.').map(Number);
    if (!Number.isFinite(ms) || ms < this._lastMs) return;
    this._counter = Math.max(ms > this._lastMs ? 0 : this._counter, counter || 0);
    this._lastMs = ms;
  }

  _nextSeq() {
    const row = this.db.prepare('SELECT MAX(seq) AS s FROM changes WHERE origin = ?').get(this.stationId);
    return (row && row.s != null ? Number(row.s) : 0) + 1;
  }

  // ---- validation -------------------------------------------------------
  // Build a clean QSO from operator input. Throws ValidationError naming the field.
  normalizeInput(input, station = {}) {
    const call = normalizeCall(input.call);
    if (!looksLikeCall(call)) throw new ValidationError('call', 'Callsign looks wrong');
    const ctx = this._ctx() || {};
    const exchange = ctx.general ? this._generalDetails(input, ctx) : this._contestExchange(input, ctx);
    const band = getBand(input.band);
    if (!band || (band.general && !ctx.general)) throw new ValidationError('band', ctx.general ? 'Pick a band' : 'Pick a Field Day band');
    const mode = getMode(input.mode);
    if (!mode) throw new ValidationError('mode', 'Pick a mode');
    const tsEpoch = input.ts_epoch != null ? Number(input.ts_epoch) : this.now();
    const freq = input.freq_khz != null && input.freq_khz !== '' ? Number(input.freq_khz) : null;
    const role = input.role ?? station.role;
    return {
      call,
      band: band.id,
      mode: mode.id,
      mode_group: mode.group,
      ...exchange,
      freq_khz: Number.isFinite(freq) ? freq : null,
      ts: new Date(tsEpoch).toISOString(),
      ts_epoch: tsEpoch,
      operator: normalizeCall(input.operator ?? station.operator ?? ''),
      station_id: input.station_id || this.stationId,
      station_name: String(input.station_name ?? station.name ?? ''),
      event: input.event ?? ctx.id ?? '',
      role: !ctx.general && ['main', 'gota', 'vhf'].includes(role) ? role : 'main',
    };
  }

  _contestExchange(input, ctx) {
    const cls = parseClass(input.class, ctx.classLetters || 'ABCDEF');
    if (!cls) throw new ValidationError('class', `Class should be ${ctx.classHelp || 'a number and a letter A to F, like 3A'}`);
    const secText = String(input.section || '').trim().toUpperCase();
    const section = (ctx.extraSections || []).includes(secText) ? secText : resolveSection(input.section);
    if (!section) throw new ValidationError('section', 'Unknown section');
    return { class: cls.text, section };
  }

  // General logging: everything but the call is optional.
  _generalDetails(input, ctx) {
    const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    const rst = (field) => {
      const v = text(input[field], 10).toUpperCase();
      if (v && !/^[-+]?\d{1,3}[A-Z]{0,2}$/.test(v)) throw new ValidationError(field, 'Signal report should look like 59, 599 or -12');
      return v;
    };
    let theirParks;
    try { theirParks = parseParks(input.their_parks, homePrefix(ctx.parks)); } catch (err) { throw new ValidationError('their_parks', err.message); }
    return {
      class: '', section: '', their_parks: theirParks.join(','),
      rst_sent: rst('rst_sent'), rst_rcvd: rst('rst_rcvd'),
      name: text(input.name, 40), qth: text(input.qth, 60), state: normalizeState(text(input.state, 40)),
      grid: text(input.grid, 8).toUpperCase(), notes: text(input.notes, 300),
    };
  }

  // ---- writes -----------------------------------------------------------
  _record(op, qsoId, body) {
    const change = {
      id: crypto.randomUUID(),
      origin: this.stationId,
      seq: this._nextSeq(),
      version: this._nextVersion(),
      op,
      qso_id: qsoId,
      body,
    };
    this.applyChange(change);
    return change;
  }

  // Who made an edit or delete: the operator signed in, and the station. Kept in
  // the change itself, so it syncs, and passes through older versions untouched.
  _by(station) {
    return { operator: normalizeCall(station.operator || ''), station: String(station.name || '') };
  }

  // id: set by a tablet, which may send the same contact twice (see src/net/tablet.js).
  logQso(input, station = {}, id = crypto.randomUUID()) {
    const q = this.normalizeInput(input, station);
    this._record('upsert', id, { id, ...q });
    return this.getQso(id);
  }

  updateQso(id, patch, station = {}) {
    const cur = this.getQso(id);
    if (!cur || cur.deleted) throw new ValidationError('id', 'That QSO no longer exists');
    const merged = { ...cur, ...patch };
    if (patch.time_utc !== undefined) merged.ts_epoch = parseUtcTime(patch.time_utc, cur.ts_epoch);
    const q = this.normalizeInput({ ...merged, ts_epoch: merged.ts_epoch }, station);
    // Keep who logged it originally.
    q.station_id = cur.station_id;
    q.station_name = cur.station_name;
    if (patch.operator === undefined) q.operator = cur.operator;
    if (patch.role === undefined) q.role = cur.role;
    this._record('upsert', id, { id, ...q, by: this._by(station) });
    return this.getQso(id);
  }

  deleteQso(id, station = {}) {
    const cur = this.getQso(id);
    if (!cur || cur.deleted) return false;
    this._record('delete', id, { id, by: this._by(station) });
    return true;
  }

  // Apply one change, local or from a peer. Idempotent: a change seen before is
  // ignored, and an older version never overwrites a newer one. Returns true if
  // the change was new.
  applyChange(change) {
    return transaction(this.db, () => {
      const seen = this.db.prepare('SELECT 1 AS x FROM changes WHERE id = ?').get(change.id);
      if (seen) return false;
      // Two copies of one log used this number. The one that made this change sends it again under a new id.
      if (this.db.prepare('SELECT 1 AS x FROM changes WHERE origin = ? AND seq = ?').get(change.origin, change.seq)) return false;
      this.db.prepare(`INSERT INTO changes (id, origin, seq, version, op, qso_id, body, received_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(change.id, change.origin, change.seq, change.version, change.op, change.qso_id,
          JSON.stringify(change.body), this.now());
      this._observeVersion(change.version);

      const cur = this.db.prepare('SELECT version FROM qsos WHERE id = ?').get(change.qso_id);
      if (cur && cur.version >= change.version) return true; // newer state already here

      if (change.op === 'delete') {
        if (cur) this.db.prepare('UPDATE qsos SET deleted = 1, version = ? WHERE id = ?').run(change.version, change.qso_id);
        else {
          // Delete arrived before the QSO itself: keep a marker row so the
          // older upsert, when it comes, does not resurrect it.
          this.db.prepare(`INSERT INTO qsos (id, call, band, mode, mode_group, class, section, ts, ts_epoch, station_id, deleted, version)
                           VALUES (?, '', '', '', '', '', '', '', 0, '', 1, ?)`).run(change.qso_id, change.version);
        }
        return true;
      }

      const b = change.body;
      this.db.prepare(`INSERT INTO qsos (id, call, band, mode, mode_group, class, section, freq_khz, ts, ts_epoch,
                         operator, station_id, station_name, role, event, ${GENERAL_FIELDS.join(', ')}, deleted, version)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${GENERAL_FIELDS.map(() => '?').join(', ')}, 0, ?)
                       ON CONFLICT(id) DO UPDATE SET call = excluded.call, band = excluded.band, mode = excluded.mode,
                         mode_group = excluded.mode_group, class = excluded.class, section = excluded.section,
                         freq_khz = excluded.freq_khz, ts = excluded.ts, ts_epoch = excluded.ts_epoch,
                         operator = excluded.operator, station_id = excluded.station_id,
                         station_name = excluded.station_name, role = excluded.role, event = excluded.event,
                         ${GENERAL_FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')}, deleted = 0,
                         version = excluded.version`)
        .run(change.qso_id, b.call, b.band, b.mode, b.mode_group, b.class, b.section, b.freq_khz ?? null,
          b.ts, b.ts_epoch, b.operator || '', b.station_id, b.station_name || '', b.role || 'main', b.event || '', ...GENERAL_FIELDS.map((f) => b[f] || ''), change.version);
      return true;
    });
  }

  // ---- sync support (used in step 3) -----------------------------------
  // What this station holds: highest seq seen per origin.
  syncVector() {
    const rows = this.db.prepare('SELECT origin, MAX(seq) AS s FROM changes GROUP BY origin').all();
    return Object.fromEntries(rows.map((r) => [r.origin, Number(r.s)]));
  }

  // Changes a peer lacks, given its vector.
  changesSince(vector = {}, limit = 500) {
    const out = [];
    const origins = this.db.prepare('SELECT DISTINCT origin FROM changes').all().map((r) => r.origin);
    for (const origin of origins) {
      const after = vector[origin] || 0;
      const rows = this.db.prepare('SELECT * FROM changes WHERE origin = ? AND seq > ? ORDER BY seq LIMIT ?')
        .all(origin, after, limit - out.length);
      for (const r of rows) out.push({ id: r.id, origin: r.origin, seq: Number(r.seq), version: r.version, op: r.op, qso_id: r.qso_id, body: JSON.parse(r.body) });
      if (out.length >= limit) break;
    }
    return out;
  }

  // ---- reads ------------------------------------------------------------
  _row(r) {
    if (!r) return null;
    return { ...r, deleted: Boolean(r.deleted), ts_epoch: Number(r.ts_epoch) };
  }

  getQso(id) {
    return this._row(this.db.prepare('SELECT * FROM qsos WHERE id = ?').get(id));
  }

  // Only the current event's QSOs count anywhere (scoring, dupes, exports, upload).
  // ctx: { id, general, parks (ours, in a Parks on the Air log), classLetters, classHelp, extraSections }, or a function returning it.
  setEventContext(ctx) {
    this.eventCtx = ctx;
  }

  _ctx() {
    return typeof this.eventCtx === 'function' ? this.eventCtx() : this.eventCtx;
  }

  _eventWhere() {
    const ctx = this._ctx();
    const id = ctx && ctx.id;
    if (!id) return { sql: '', params: [] };
    return { sql: " AND (event = ? OR (event = '' AND ? = 1))", params: [id, id.startsWith('FD') ? 1 : 0] };
  }

  allQsos({ includeDeleted = false, allEvents = false } = {}) {
    const ev = allEvents ? { sql: '', params: [] } : this._eventWhere();
    const where = includeDeleted ? "call <> ''" : 'deleted = 0';
    return this.db.prepare(`SELECT * FROM qsos WHERE ${where}${ev.sql} ORDER BY ts_epoch, id`).all(...ev.params).map((r) => this._row(r));
  }

  // Every edit and delete of the current event's contacts, oldest first.
  history() {
    const changes = this.db.prepare(`SELECT id, origin, version, op, qso_id, body FROM changes WHERE qso_id IN
                                     (SELECT qso_id FROM changes GROUP BY qso_id HAVING COUNT(*) > 1)`).all()
      .map((r) => ({ ...r, body: JSON.parse(r.body) }));
    const stationNames = Object.fromEntries(this.db.prepare("SELECT station_id, station_name FROM qsos WHERE station_name <> '' ORDER BY ts_epoch").all()
      .map((r) => [r.station_id, r.station_name]));
    const ctx = this._ctx();
    const id = ctx && ctx.id;
    const inEvent = (event) => !id || event === id || (event === '' && id.startsWith('FD'));
    return buildHistory(changes, { stationNames, inEvent });
  }

  // QSO counts per event, for Setup.
  eventCounts() {
    const rows = this.db.prepare("SELECT event, COUNT(*) AS n FROM qsos WHERE deleted = 0 AND call <> '' GROUP BY event").all();
    return Object.fromEntries(rows.map((r) => [r.event || 'FD', Number(r.n)]));
  }

  // Most recent QSOs, newest first, each flagged if it is a dupe.
  recent(limit = 50) {
    const all = this.allQsos();
    const dupes = findDupes(all);
    return all.slice(-limit).reverse().map((q) => ({ ...q, dupe: dupes.has(q.id) }));
  }

  // As the call is typed: is it a dupe here, where else it was worked, and
  // known calls that contain what has been typed so far.
  checkCall(text, band, modeGroup, role = 'main') {
    const call = normalizeCall(text);
    if (!call) return { call, dupe: false, worked: [], partials: [] };
    const gota = role === 'gota';
    const ev = this._eventWhere();
    const worked = this.db.prepare(`SELECT DISTINCT band, mode_group FROM qsos
                                    WHERE deleted = 0 AND call = ? AND (role = 'gota') = ?${ev.sql}`)
      .all(call, gota ? 1 : 0, ...ev.params).map((r) => ({ band: r.band, mode_group: r.mode_group }));
    const general = Boolean((this._ctx() || {}).general);
    const dupe = !general && worked.some((w) => w.band === band && w.mode_group === modeGroup);
    // General logging: who they were last time, instead of a dupe warning.
    const last = general
      ? this._row(this.db.prepare(`SELECT * FROM qsos WHERE deleted = 0 AND call = ?${ev.sql} ORDER BY ts_epoch DESC LIMIT 1`).get(call, ...ev.params)) : null;
    // Parks on the Air: contacts with them this UTC day, which count once per band, mode and park.
    const ctx = this._ctx() || {};
    const today = ctx.parks
      ? this.db.prepare(`SELECT band, mode, their_parks FROM qsos WHERE deleted = 0 AND call = ? AND ts >= ?${ev.sql} ORDER BY ts_epoch`)
        .all(call, new Date(this.now()).toISOString().slice(0, 10), ...ev.params).map((r) => ({ ...r })) : [];
    let partials = [];
    if (call.length >= 2) {
      const like = '%' + call.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
      partials = this.db.prepare(`SELECT DISTINCT call FROM qsos WHERE deleted = 0 AND call LIKE ? ESCAPE '\\'
                                  ORDER BY call LIMIT 12`).all(like).map((r) => r.call);
    }
    return { call, dupe, worked, partials, last, today };
  }

  // ---- call parking -----------------------------------------------------
  listParked() {
    const cutoff = this.now() - PARK_TTL_MS;
    this.db.prepare('DELETE FROM parked WHERE parked_at < ?').run(cutoff);
    return this.db.prepare('SELECT slot, call, parked_at FROM parked ORDER BY slot').all()
      .map((r) => ({ slot: Number(r.slot), call: r.call, parked_at: Number(r.parked_at) }));
  }

  // Park a call in the first free slot; when all 9 are full the oldest is replaced.
  // Parking a call that is already parked just refreshes it.
  park(text) {
    const call = normalizeCall(text);
    if (!call) return null;
    const parked = this.listParked();
    const existing = parked.find((p) => p.call === call);
    let slot;
    if (existing) slot = existing.slot;
    else {
      const used = new Set(parked.map((p) => p.slot));
      slot = [...Array(PARK_SLOTS).keys()].map((i) => i + 1).find((s) => !used.has(s));
      if (!slot) slot = [...parked].sort((a, b) => a.parked_at - b.parked_at)[0].slot;
    }
    this.db.prepare('INSERT INTO parked (slot, call, parked_at) VALUES (?, ?, ?) ON CONFLICT(slot) DO UPDATE SET call = excluded.call, parked_at = excluded.parked_at')
      .run(slot, call, this.now());
    return slot;
  }

  unpark(slot) {
    const row = this.db.prepare('SELECT call FROM parked WHERE slot = ?').get(Number(slot));
    if (!row) return null;
    this.db.prepare('DELETE FROM parked WHERE slot = ?').run(Number(slot));
    return row.call;
  }

  // Logging a call clears it from the parked list.
  clearParkedCall(call) {
    this.db.prepare('DELETE FROM parked WHERE call = ?').run(normalizeCall(call));
  }
}

module.exports = { LogStore, GENERAL_FIELDS, ValidationError, PARK_SLOTS, PARK_TTL_MS };
