'use strict';

// WSJT-X (and JTDX) UDP messages. WSJT-X sends these to the address and port set
// in its Settings › Reporting › UDP Server (default 127.0.0.1:2237).
// Format: Qt QDataStream, big-endian. Each datagram starts with the magic
// number, a schema number and a message type, then the sender's id.
// Reference: WSJT-X source, Network/NetworkMessage.hpp.

const dgram = require('node:dgram');
const os = require('node:os');
const { EventEmitter } = require('node:events');

const MAGIC = 0xadbccbda;
const TYPE = { HEARTBEAT: 0, STATUS: 1, QSO_LOGGED: 5, CLOSE: 6, LOGGED_ADIF: 12 };
const DEFAULT_PORT = 2237;
// WSJT-X's "special operating activity" numbers (Status message).
const SPECIAL_OPS = ['none', 'NA VHF', 'EU VHF', 'Field Day', 'RTTY Roundup', 'WW Digi', 'Fox', 'Hound', 'ARRL Digi'];
const FIELD_DAY_OP = 3;

// Julian day number of 1970-01-01.
const UNIX_JD = 2440588;

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  need(n) { if (this.o + n > this.b.length) throw new RangeError('Message ended early'); }
  u8() { this.need(1); return this.b.readUInt8(this.o++); }
  bool() { return this.u8() !== 0; }
  u32() { this.need(4); const v = this.b.readUInt32BE(this.o); this.o += 4; return v; }
  i32() { this.need(4); const v = this.b.readInt32BE(this.o); this.o += 4; return v; }
  u64() { this.need(8); const v = this.b.readBigUInt64BE(this.o); this.o += 8; return Number(v); }
  i64() { this.need(8); const v = this.b.readBigInt64BE(this.o); this.o += 8; return Number(v); }
  // QByteArray holding UTF-8; length 0xffffffff means null.
  utf8() {
    const n = this.u32();
    if (n === 0xffffffff) return '';
    this.need(n);
    const s = this.b.toString('utf8', this.o, this.o + n);
    this.o += n;
    return s;
  }
  // QDateTime: QDate (Julian day), QTime (ms after midnight), time spec. Returns epoch ms (UTC).
  datetime() {
    const jd = this.i64();
    const ms = this.u32();
    const spec = this.u8();
    let offsetMs = 0;
    if (spec === 2) offsetMs = this.i32() * 1000;
    else if (spec === 3) this.utf8(); // time zone id: WSJT-X sends UTC, so ignore it
    if (ms === 0xffffffff) return null;
    return (jd - UNIX_JD) * 86400000 + ms - offsetMs;
  }
  more() { return this.o < this.b.length; }
}

// Parse one datagram. Returns { type, id, ... } or null for anything that is
// not a WSJT-X message. Throws only on a WSJT-X message cut short.
function parseMessage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || buf.readUInt32BE(0) !== MAGIC) return null;
  const r = new Reader(buf);
  r.u32();
  const schema = r.u32();
  const type = r.u32();
  const id = r.utf8();
  const base = { type, id, schema };
  switch (type) {
    case TYPE.HEARTBEAT: {
      const out = { ...base, kind: 'heartbeat', maxSchema: r.u32() };
      if (r.more()) out.version = r.utf8();
      if (r.more()) out.revision = r.utf8();
      return out;
    }
    case TYPE.STATUS: {
      const out = { ...base, kind: 'status', dialHz: r.u64(), mode: r.utf8(), dxCall: r.utf8(), report: r.utf8(), txMode: r.utf8(), txEnabled: r.bool(), transmitting: r.bool(), decoding: r.bool() };
      // Later fields were added over the years; read what this version sent.
      try {
        r.u32(); r.u32(); // rx DF, tx DF
        out.deCall = r.utf8(); out.deGrid = r.utf8(); out.dxGrid = r.utf8();
        r.bool(); // tx watchdog
        out.subMode = r.utf8(); r.bool(); // fast mode
        out.specialOp = r.u8();
      } catch { /* older WSJT-X */ }
      return out;
    }
    case TYPE.QSO_LOGGED: {
      const out = { ...base, kind: 'qso' };
      out.timeOff = r.datetime();
      out.call = r.utf8(); out.grid = r.utf8();
      out.freqHz = r.u64();
      out.mode = r.utf8();
      out.rstSent = r.utf8(); out.rstRcvd = r.utf8(); out.power = r.utf8();
      out.comments = r.utf8(); out.name = r.utf8();
      out.timeOn = r.datetime();
      out.operator = r.utf8(); out.myCall = r.utf8(); out.myGrid = r.utf8();
      out.exchSent = r.utf8(); out.exchRcvd = r.utf8();
      if (r.more()) out.propMode = r.utf8();
      return out;
    }
    case TYPE.LOGGED_ADIF:
      return { ...base, kind: 'adif', adif: r.utf8() };
    case TYPE.CLOSE:
      return { ...base, kind: 'close' };
    default:
      return { ...base, kind: 'other' };
  }
}

// Fields of the first record in an ADIF text, keys in lower case.
function parseAdifRecord(text) {
  const s = String(text || '');
  const eoh = s.search(/<eoh>/i);
  let i = eoh >= 0 ? eoh + 5 : 0;
  const out = {};
  const re = /<([A-Za-z0-9_]+)(?::(\d+)(?::[A-Za-z])?)?>/g;
  re.lastIndex = i;
  let m;
  while ((m = re.exec(s))) {
    const name = m[1].toLowerCase();
    if (name === 'eor') break;
    const len = m[2] ? Number(m[2]) : 0;
    out[name] = s.substr(re.lastIndex, len).trim();
    re.lastIndex += len;
  }
  return out;
}

function adifTime(date, time) {
  if (!/^\d{8}$/.test(date || '')) return null;
  const t = String(time || '0000').padEnd(6, '0');
  return Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6));
}

// A Field Day exchange as WSJT-X writes it: "3A TN" (class then section).
function parseExchange(text) {
  const words = String(text || '').toUpperCase().trim().split(/\s+/).filter(Boolean);
  const ci = words.findIndex((w) => /^[1-9][0-9]?[A-Z]$/.test(w));
  if (ci < 0) return { class: '', section: '' };
  return { class: words[ci], section: words[ci + 1] || '' };
}

// Our mode name from WSJT-X's (FT4 can arrive as MFSK with submode FT4).
function loggerModeName(mode, submode) {
  const m = String(mode || '').toUpperCase();
  const sub = String(submode || '').toUpperCase();
  if (m === 'MFSK' && sub) return sub;
  return m;
}

// One QSO in the logger's own terms, from a QSO Logged message.
function qsoFromLogged(msg) {
  const ex = parseExchange(msg.exchRcvd);
  return {
    call: String(msg.call || '').toUpperCase(),
    class: ex.class,
    section: ex.section,
    grid: msg.grid || '', rstSent: msg.rstSent || '', rstRcvd: msg.rstRcvd || '', name: msg.name || '', comments: msg.comments || '',
    mode: loggerModeName(msg.mode),
    freqKhz: msg.freqHz ? msg.freqHz / 1000 : null,
    tsEpoch: msg.timeOn || msg.timeOff || null,
    operator: String(msg.operator || '').toUpperCase(),
    source: msg.id || 'WSJT-X',
  };
}

// The same from a Logged ADIF message.
function qsoFromAdif(msg) {
  const f = parseAdifRecord(msg.adif);
  let cls = (f.class || '').toUpperCase();
  let section = (f.arrl_sect || '').toUpperCase();
  if (!cls || !section) {
    const ex = parseExchange(f.srx_string);
    cls = cls || ex.class;
    section = section || ex.section;
  }
  const mhz = Number(f.freq);
  return {
    call: String(f.call || '').toUpperCase(),
    class: cls,
    section,
    grid: f.gridsquare || '', rstSent: f.rst_sent || '', rstRcvd: f.rst_rcvd || '', name: f.name || '', comments: f.comment || '',
    mode: loggerModeName(f.mode, f.submode),
    freqKhz: Number.isFinite(mhz) && mhz > 0 ? Math.round(mhz * 1e6) / 1000 : null,
    tsEpoch: adifTime(f.qso_date, f.time_on) || adifTime(f.qso_date_off, f.time_off),
    operator: String(f.operator || '').toUpperCase(),
    source: msg.id || 'WSJT-X',
  };
}

// ---- encoding (tests and the simulator script) ----------------------------
class Writer {
  constructor() { this.parts = []; }
  u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v); this.parts.push(b); return this; }
  bool(v) { return this.u8(v ? 1 : 0); }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); this.parts.push(b); return this; }
  u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(Math.round(v))); this.parts.push(b); return this; }
  i64(v) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); this.parts.push(b); return this; }
  utf8(s) { if (s == null) return this.u32(0xffffffff); const b = Buffer.from(String(s), 'utf8'); this.u32(b.length); this.parts.push(b); return this; }
  datetime(ms) {
    const day = Math.floor(ms / 86400000);
    return this.i64(day + UNIX_JD).u32(ms - day * 86400000).u8(1);
  }
  done() { return Buffer.concat(this.parts); }
}

function header(type, id) {
  return new Writer().u32(MAGIC).u32(3).u32(type).utf8(id);
}

function encodeHeartbeat({ id = 'WSJT-X', version = '2.7.0' } = {}) {
  return header(TYPE.HEARTBEAT, id).u32(3).utf8(version).utf8('').done();
}

function encodeStatus({ id = 'WSJT-X', dialHz, mode = 'FT8', specialOp = FIELD_DAY_OP, deCall = '' }) {
  return header(TYPE.STATUS, id).u64(dialHz).utf8(mode).utf8('').utf8('').utf8(mode).bool(false).bool(false).bool(false)
    .u32(1500).u32(1500).utf8(deCall).utf8('').utf8('').bool(false).utf8('').bool(false).u8(specialOp)
    .u32(0).u32(15).utf8('Default').utf8('').done();
}

function encodeQsoLogged(q) {
  const id = q.id || 'WSJT-X';
  return header(TYPE.QSO_LOGGED, id)
    .datetime(q.timeOff ?? q.timeOn).utf8(q.call).utf8(q.grid || '').u64(q.freqHz).utf8(q.mode || 'FT8')
    .utf8(q.rstSent || '').utf8(q.rstRcvd || '').utf8(q.power || '').utf8('').utf8('')
    .datetime(q.timeOn).utf8(q.operator || '').utf8(q.myCall || '').utf8('')
    .utf8(q.exchSent || '').utf8(q.exchRcvd || '').utf8('').done();
}

function encodeLoggedAdif({ id = 'WSJT-X', adif }) {
  return header(TYPE.LOGGED_ADIF, id).utf8(adif).done();
}

// ---- listener ---------------------------------------------------------------
const SAME_QSO_MS = 2 * 60 * 1000;
const ADIF_WAIT_MS = 1500;

// Listens on a UDP port and emits:
//   'qso'    (qso)     a contact WSJT-X logged, in the logger's terms
//   'status' (status)  dial frequency, mode, special activity
//   'state'  ()        listening/heard changes
// WSJT-X sends both a QSO Logged and a Logged ADIF message for each contact;
// the first one wins and the other is dropped here.
class WsjtxListener extends EventEmitter {
  constructor({ port = DEFAULT_PORT, group = '', now = () => Date.now() } = {}) {
    super();
    this.port = Number(port) || DEFAULT_PORT;
    this.group = String(group || '').trim();
    this.now = now;
    this.socket = null;
    this.state = { listening: false, error: null, lastHeard: 0, app: '', version: '', status: null };
    this.recent = []; // { key, at }
    this.pendingAdif = new Set();
  }

  start() {
    return new Promise((resolve) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.socket = s;
      s.on('message', (buf) => this._onMessage(buf));
      s.on('error', (err) => {
        this.state = { ...this.state, listening: false, error: (err.code === 'EADDRINUSE' || err.code === 'EACCES') ? `UDP port ${this.port} is in use by another program` : err.message };
        this.emit('state');
        try { s.close(); } catch { /* already closed */ }
        if (this.socket === s) this.socket = null;
        resolve(false);
      });
      s.bind(this.port, () => {
        if (this.group) this._join(s);
        this.state = { ...this.state, listening: true, error: null };
        this.emit('state');
        resolve(true);
      });
    });
  }

  // Multicast lets WSJT-X feed this logger and other programs (GridTracker) at once.
  _join(s) {
    let joined = 0;
    const addrs = ['127.0.0.1'];
    for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) addrs.push(a.address);
    for (const a of addrs) { try { s.addMembership(this.group, a); joined += 1; } catch { /* interface can't */ } }
    if (!joined) { try { s.addMembership(this.group); } catch (err) { this.state.error = `Could not join ${this.group}: ${err.message}`; } }
  }

  stop() {
    for (const t of this.pendingAdif) clearTimeout(t);
    this.pendingAdif.clear();
    if (this.socket) { try { this.socket.close(); } catch { /* closed */ } this.socket = null; }
    this.state = { ...this.state, listening: false };
  }

  _key(q) {
    return `${q.call}|${q.mode}|${q.freqKhz ? Math.floor(q.freqKhz / 1000) : ''}`;
  }

  _seen(q) {
    const t = this.now();
    this.recent = this.recent.filter((r) => t - r.at < SAME_QSO_MS);
    return this.recent.some((r) => r.key === this._key(q));
  }

  _remember(q) {
    this.recent.push({ key: this._key(q), at: this.now() });
  }

  _onMessage(buf) {
    let msg;
    try { msg = parseMessage(buf); } catch { return; }
    if (!msg) return;
    this.state.lastHeard = this.now();
    this.state.app = msg.id;
    if (msg.kind === 'heartbeat') { this.state.version = msg.version || this.state.version; this.emit('state'); }
    else if (msg.kind === 'status') {
      this.state.status = { dialKhz: msg.dialHz / 1000, mode: msg.mode, specialOp: msg.specialOp ?? null, deCall: msg.deCall || '', at: this.now() };
      this.emit('status', this.state.status);
      this.emit('state');
    } else if (msg.kind === 'qso') {
      const q = qsoFromLogged(msg);
      if (this._seen(q)) return;
      this._remember(q);
      this.emit('qso', q);
    } else if (msg.kind === 'adif') {
      const q = qsoFromAdif(msg);
      // Give the QSO Logged message, sent alongside, a moment to arrive first.
      const t = setTimeout(() => {
        this.pendingAdif.delete(t);
        if (this._seen(q)) return;
        this._remember(q);
        this.emit('qso', q);
      }, ADIF_WAIT_MS);
      this.pendingAdif.add(t);
    } else if (msg.kind === 'close') {
      this.state.status = null;
      this.emit('state');
    }
  }
}

module.exports = {
  MAGIC, TYPE, DEFAULT_PORT, SPECIAL_OPS, FIELD_DAY_OP,
  parseMessage, parseAdifRecord, parseExchange, qsoFromLogged, qsoFromAdif,
  encodeHeartbeat, encodeStatus, encodeQsoLogged, encodeLoggedAdif,
  WsjtxListener,
};
