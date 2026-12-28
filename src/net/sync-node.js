'use strict';

// Peer-to-peer LAN sync. There is no main station: every station runs one of
// these, holds the whole log, and pulls from every peer it knows the changes
// it lacks. A station that was off catches up on its next pull.
//
// - Discovery: UDP broadcast announcements, plus an optional manual peer list
//   for networks that block broadcast.
// - Transport: HTTP POST /n4jhc/sync. Request and response bodies are signed
//   with HMAC-SHA256 under the event key, so a logger from another event (or
//   anyone else on the wifi) can't read or inject QSOs.
// - A local change sends a UDP "poke" so peers pull at once instead of waiting
//   for the next round.

const http = require('node:http');
const dgram = require('node:dgram');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const PROTOCOL = 1;
const MAX_BODY = 8 * 1024 * 1024;
const ONLINE_MS = 10000;
const HISTORY_MINUTES = 60;
const LOG_SIZE = 300;
const FORGET_MS = 120000;

function sign(key, body) {
  return crypto.createHmac('sha256', String(key)).update(body).digest('hex');
}

function signatureOk(key, body, sig) {
  if (!sig || typeof sig !== 'string' || sig.length !== 64) return false;
  const want = Buffer.from(sign(key, body), 'hex');
  const got = Buffer.from(sig, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// A short public id for the event key, sent in announcements so stations of
// other events ignore each other. It reveals nothing useful about the key.
function keyId(key) {
  return crypto.createHash('sha256').update('n4jhc:' + key).digest('hex').slice(0, 12);
}

function broadcastAddresses() {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || !a.netmask) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      out.add(ip.map((o, i) => (o | (~mask[i] & 255))).join('.'));
    }
  }
  return [...out];
}

function parseHostPort(text, defaultPort) {
  const t = String(text || '').trim();
  if (!t) return null;
  const m = /^\[?([^\]]+?)\]?(?::(\d+))?$/.exec(t);
  if (!m) return null;
  return { address: m[1], port: m[2] ? Number(m[2]) : defaultPort };
}

class SyncNode extends EventEmitter {
  // store: LogStore. getConfig(): { eventKey, manualPeers: [] }.
  // stationInfo(): { name, operator, band, mode, role, display, tabletPort, tablets } for the network panel.
  // statusInfo(): this station's full status for the admin dashboard (no secrets).
  constructor({ store, getConfig, stationInfo, statusInfo = () => ({}), port = 47812, udpPort = 47811, pullEveryMs = 1500, announceEveryMs = 3000, discovery = true, forgetMs = FORGET_MS }) {
    super();
    this.store = store;
    this.getConfig = getConfig;
    this.stationInfo = stationInfo;
    this.statusInfo = statusInfo;
    // Counters for the admin dashboard. Nothing here affects syncing.
    this.startedAt = Date.now();
    this.stats = {
      served: { requests: 0, bytes: 0, changes: 0 },
      pulls: { ok: 0, failed: 0, bytesIn: 0, bytesOut: 0, changesIn: 0 },
      udp: { announcesIn: 0, pokesIn: 0, pokesOut: 0, foreignKey: 0 },
      rejected: { count: 0, recent: [] },
    };
    this.history = []; // per-minute buckets, newest last
    this.events = []; // network event log, newest last
    this.port = port;
    this.udpPort = udpPort;
    this.pullEveryMs = pullEveryMs;
    this.announceEveryMs = announceEveryMs;
    this.discovery = discovery;
    this.forgetMs = forgetMs;
    // Tells our own announcements from those of another logger using the same station id.
    this.run = crypto.randomUUID();
    this.peers = new Map(); // key "address:port" -> peer record
    this.foreign = new Map(); // stations announcing another event key: id -> last heard
    this.inFlight = new Set();
    this.timers = [];
    this.server = null;
    this.udp = null;
    this.stopped = true;
  }

  get stationId() {
    return this.store.stationId;
  }

  key() {
    return String(this.getConfig().eventKey || '');
  }

  info() {
    return { id: this.stationId, run: this.run, port: this.port, clock: Date.now(), protocol: PROTOCOL, vector: this.store.syncVector(), ...this.stationInfo() };
  }

  // Two copies of one log share a station id. True if `from` proves it: the same id
  // in another logger, or changes under our id that we never made.
  _idTaken(from, vector) {
    if (from.id === this.stationId) return from.run !== this.run;
    return ((vector || {})[this.stationId] || 0) > (this.store.syncVector()[this.stationId] || 0);
  }

  // A station using an id we gave up, because it was in use twice, must give it up too.
  _isTwin(from) {
    if (from.id === this.stationId) return from.run !== this.run;
    // Without `run` it's an older version, which wouldn't understand: sync with it as usual.
    return Boolean(from.run) && this.store.getMeta('former_ids', []).includes(from.id);
  }

  _splitIdentity() {
    this.store.splitIdentity();
    this._log('identity', 'Another copy of this log was using the same station id, so this station took a new one');
    this.emit('changed', { applied: 0, sharedChanged: false });
    this._announce();
  }

  // ---- admin counters ------------------------------------------------------
  _bucket() {
    const minute = Math.floor(Date.now() / 60000) * 60000;
    let b = this.history[this.history.length - 1];
    if (!b || b.t !== minute) {
      b = { t: minute, pullsOk: 0, pullsFailed: 0, bytesIn: 0, bytesOut: 0, changesIn: 0, changesOut: 0, served: 0 };
      this.history.push(b);
      while (this.history.length > HISTORY_MINUTES) this.history.shift();
    }
    return b;
  }

  _log(kind, text, extra = {}) {
    this.events.push({ at: Date.now(), kind, text, ...extra });
    while (this.events.length > LOG_SIZE) this.events.shift();
  }

  _reject(address, reason) {
    const r = this.stats.rejected;
    r.count++;
    const last = r.recent[r.recent.length - 1];
    if (last && last.address === address && last.reason === reason) { last.count++; last.at = Date.now(); return; }
    r.recent.push({ at: Date.now(), address, reason, count: 1 });
    while (r.recent.length > 20) r.recent.shift();
    this._log('security', `Refused ${address}: ${reason}`);
  }

  _peerName(p) {
    return p.info?.name || p.address;
  }

  // Note when peers come and go, for the event log.
  _checkOnline() {
    const now = Date.now();
    for (const p of this.peers.values()) {
      const online = Boolean(p.lastSeen && now - p.lastSeen < ONLINE_MS);
      if (online && !p.wasOnline) {
        p.onlineSince = now;
        this._log('online', `${this._peerName(p)} (${p.address}) came online`, { peer: p.id });
      } else if (!online && p.wasOnline) {
        p.offlineSince = now;
        this._log('offline', `${this._peerName(p)} (${p.address}) went offline${p.lastError ? `: ${p.lastError}` : ''}`, { peer: p.id });
      }
      p.wasOnline = online;
    }
  }

  // Everything the admin dashboard shows about this station's networking.
  adminStats() {
    return {
      startedAt: this.startedAt,
      port: this.port,
      udpPort: this.udpPort,
      discovery: this.discovery && Boolean(this.udp),
      stats: this.stats,
      history: this.history,
      events: this.events.slice(-150),
      peers: this.peerList(),
    };
  }

  // Ask a peer for its full status (signed with the event key). Used by the
  // admin dashboard so one station can show every station.
  async fetchStatus(peerKey, timeoutMs = 2500) {
    const peer = this.peers.get(peerKey);
    if (!peer) throw new Error('Unknown peer');
    const key = this.key();
    if (!key) throw new Error('No event key');
    const body = JSON.stringify({ from: this.info() });
    const t0 = Date.now();
    const res = await fetch(`${this._baseUrl(peer)}/n4jhc/status`, {
      method: 'POST', body, headers: { 'content-type': 'application/json', 'x-n4jhc-sig': sign(key, body) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    if (res.status === 403) throw new Error('Event key does not match');
    if (res.status === 404) throw new Error('Older logger version (no status)');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!signatureOk(key, text, res.headers.get('x-n4jhc-sig'))) throw new Error('Bad signature from peer');
    const msg = JSON.parse(text);
    return { ...msg.status, fetchMs: Date.now() - t0 };
  }

  // Peer keys of stations seen online, for fetchStatus.
  onlinePeerKeys() {
    const now = Date.now();
    return [...this.peers.entries()].filter(([, p]) => p.id && p.id !== this.stationId && p.lastSeen && now - p.lastSeen < ONLINE_MS).map(([k]) => k);
  }

  // How many loggers with another event key were heard in the last minute.
  foreignCount() {
    if (!this.key()) return 0;
    for (const [id, at] of this.foreign) if (Date.now() - at > 60000) this.foreign.delete(id);
    return this.foreign.size;
  }

  // Manual peers that have never answered.
  silentManualPeers() {
    return [...this.peers.values()].filter((p) => p.manual && !p.id && p.lastError).map((p) => ({ address: p.address, error: p.lastError }));
  }

  _baseUrl(peer) {
    return `http://${peer.address.includes(':') ? `[${peer.address}]` : peer.address}:${peer.port}`;
  }

  async start() {
    this.stopped = false;
    await this._startServer();
    if (this.discovery) await this._startUdp();
    this.timers.push(setInterval(() => this.pullAll(), this.pullEveryMs));
    this.timers.push(setInterval(() => this._checkOnline(), 1000));
    this._log('start', `Sync started on TCP ${this.port}${this.discovery ? `, discovery on UDP ${this.udpPort}` : ''}`);
    if (this.discovery) this.timers.push(setInterval(() => this._announce(), this.announceEveryMs));
    this._announce();
    this.pullAll();
  }

  async stop() {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.udp) { try { this.udp.close(); } catch { /* closed */ } this.udp = null; }
    if (this.server) {
      // Drop open connections now: close() waits for them, and one a peer opened
      // without sending anything would keep it waiting for good.
      const closed = new Promise((r) => this.server.close(() => r()));
      this.server.closeAllConnections();
      await closed;
      this.server = null;
    }
  }

  // Call after any local change so peers pull straight away.
  poke() {
    if (!this.udp || !this.key()) return;
    this.stats.udp.pokesOut++;
    this._sendUdp({ t: 'n4jhc-poke', v: PROTOCOL, k: keyId(this.key()), id: this.stationId, run: this.run, port: this.port });
  }

  // Peers as the network panel shows them.
  peerList() {
    const now = Date.now();
    return [...this.peers.values()]
      .filter((p) => p.id !== this.stationId)
      .map((p) => ({
        id: p.id, address: p.address, port: p.port, manual: Boolean(p.manual),
        name: p.info?.name || '', operator: p.info?.operator || '', band: p.info?.band || '', mode: p.info?.mode || '',
        role: p.info?.role || '', display: Boolean(p.info?.display),
        tabletPort: p.info?.tabletPort || null, tablets: Array.isArray(p.info?.tablets) ? p.info.tablets : [], lastSeen: p.lastSeen || null, online: Boolean(p.lastSeen && now - p.lastSeen < ONLINE_MS),
        clockSkewMs: p.clockSkewMs ?? null, lastError: p.lastError || null, lastErrorAt: p.lastErrorAt || null,
        vector: p.info?.vector || null,
        link: p.link ? { ...p.link } : null, firstSeen: p.firstSeen || null, onlineSince: p.onlineSince || null, offlineSince: p.offlineSince || null,
      }))
      .sort((a, b) => (a.name || a.address).localeCompare(b.name || b.address));
  }

  // ---- server ------------------------------------------------------------
  _startServer() {
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this._handle(req, res));
      this.server.on('error', reject);
      this.server.listen(this.port, () => {
        this.port = this.server.address().port;
        this.server.off('error', reject);
        this.server.on('error', (err) => this.emit('error', err));
        resolve();
      });
    });
  }

  _handle(req, res) {
    if (req.method !== 'POST' || (req.url !== '/n4jhc/sync' && req.url !== '/n4jhc/status')) { res.writeHead(404).end(); return; }
    const remote = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) req.destroy(); else chunks.push(c); });
    req.on('end', () => {
      const key = this.key();
      const body = Buffer.concat(chunks).toString('utf8');
      if (!key || !signatureOk(key, body, req.headers['x-n4jhc-sig'])) {
        this._reject(remote, key ? 'wrong event key or bad signature' : 'this station has no event key');
        res.writeHead(403).end();
        return;
      }
      let msg;
      try { msg = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
      if (!msg.from || (msg.from.id === this.stationId && (msg.from.run === this.run || req.url !== '/n4jhc/sync'))) { res.writeHead(400).end(); return; }

      if (req.url === '/n4jhc/status') {
        let status;
        try { status = this.statusInfo(); } catch (err) { status = { error: err.message }; }
        const out = JSON.stringify({ from: this.info(), status });
        res.writeHead(200, { 'content-type': 'application/json', 'x-n4jhc-sig': sign(key, out) });
        res.end(out);
        return;
      }

      if (this._isTwin(msg.from)) {
        const out = JSON.stringify({ from: this.info(), twin: msg.from.id, changes: [], shared: {} });
        res.writeHead(200, { 'content-type': 'application/json', 'x-n4jhc-sig': sign(key, out) });
        res.end(out);
        if (msg.from.id === this.stationId) this._splitIdentity();
        return;
      }
      if (this._idTaken(msg.from, msg.vector)) this._splitIdentity();

      // The asker's shared settings ride along, so settings spread both ways.
      this._applyShared(msg.shared);
      const remoteAddr = remote;
      this._sawPeer(remoteAddr, msg.from.port, msg.from);

      const changes = this.store.changesSince(msg.vector || {}, 500);
      const out = JSON.stringify({ from: this.info(), changes, more: changes.length >= 500, shared: this.store.sharedSnapshot() });
      res.writeHead(200, { 'content-type': 'application/json', 'x-n4jhc-sig': sign(key, out) });
      res.end(out);
      this.stats.served.requests++;
      this.stats.served.bytes += out.length;
      this.stats.served.changes += changes.length;
      const b = this._bucket();
      b.served++;
      b.bytesOut += out.length;
      b.changesOut += changes.length;

      // If the asker holds changes we lack, pull from it now.
      const mine = this.store.syncVector();
      const theirs = msg.vector || {};
      if (Object.entries(theirs).some(([o, seq]) => (mine[o] || 0) < seq)) this._pullFrom(this._peerKey(remoteAddr, msg.from.port));
    });
  }

  // ---- client ------------------------------------------------------------
  pullAll() {
    if (this.stopped || !this.key()) return;
    const manual = new Set();
    for (const m of this.getConfig().manualPeers || []) {
      const hp = parseHostPort(m, 47812);
      if (hp) manual.add(this._ensurePeer(hp.address, hp.port, { manual: true }));
    }
    for (const [k, p] of this.peers) if (p.manual && !manual.has(k)) p.manual = false; // taken out of Setup
    for (const k of this.peers.keys()) this._pullFrom(k);
  }

  async _pullFrom(peerKey) {
    const peer = this.peers.get(peerKey);
    if (!peer || this.inFlight.has(peerKey) || this.stopped) return;
    this.inFlight.add(peerKey);
    try {
      for (let round = 0; round < 20; round++) {
        const key = this.key();
        const me = this.stationId;
        const t0 = Date.now();
        const body = JSON.stringify({ from: this.info(), vector: this.store.syncVector(), shared: this.store.sharedSnapshot() });
        const res = await fetch(`${this._baseUrl(peer)}/n4jhc/sync`, {
          method: 'POST', body, headers: { 'content-type': 'application/json', 'x-n4jhc-sig': sign(key, body) },
          signal: AbortSignal.timeout(4000),
        });
        const text = await res.text();
        if (res.status === 403) throw new Error('Event key does not match');
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (!signatureOk(key, text, res.headers.get('x-n4jhc-sig'))) throw new Error('Bad signature from peer');
        const msg = JSON.parse(text);
        const t1 = Date.now();
        if (msg.from?.run === this.run) { this.peers.delete(peerKey); return; } // talking to ourselves
        if (this.stationId !== me) continue; // got a new id meanwhile, so this answers the wrong question
        if (msg.twin === me || this._idTaken(msg.from, msg.from.vector)) { this._splitIdentity(); continue; }
        const link = this._link(peer);
        const rtt = t1 - t0;
        const n = (msg.changes || []).length;
        link.pullsOk++;
        link.bytesIn += text.length;
        link.bytesOut += body.length;
        link.changesIn += n;
        link.lastRttMs = rtt;
        link.rttMs = link.rttMs == null ? rtt : Math.round(link.rttMs * 0.8 + rtt * 0.2);
        link.maxRttMs = Math.max(link.maxRttMs, rtt);
        if (!peer.firstSeen) peer.firstSeen = t1;
        const st = this.stats.pulls;
        st.ok++; st.bytesIn += text.length; st.bytesOut += body.length; st.changesIn += n;
        const b = this._bucket();
        b.pullsOk++; b.bytesIn += text.length; b.bytesOut += body.length; b.changesIn += n;
        peer.id = msg.from.id;
        peer.info = msg.from;
        peer.lastSeen = t1;
        peer.lastError = null;
        peer.clockSkewMs = Number(msg.from.clock) - (t0 + t1) / 2;
        this._dedupePeers(peerKey, peer.id);
        let applied = 0;
        for (const c of msg.changes || []) if (this.store.applyChange(c)) applied++;
        const sharedChanged = this._applyShared(msg.shared);
        if (applied || sharedChanged) this.emit('changed', { applied, sharedChanged, from: peer.id });
        if (!msg.more) break;
      }
    } catch (err) {
      const why = err.name === 'TimeoutError' ? 'No answer' : (err.cause?.code || err.message);
      if (why !== peer.lastError && why === 'Event key does not match') this._log('security', `${this._peerName(peer)} (${peer.address}) has a different event key`);
      peer.lastError = why;
      peer.lastErrorAt = Date.now();
      this._link(peer).pullsFailed++;
      this.stats.pulls.failed++;
      this._bucket().pullsFailed++;
      // Forget peers that have been silent, or never answered, for 2 minutes; keep manual ones.
      if (!peer.manual && Date.now() - (peer.lastSeen || peer.addedAt) > this.forgetMs) {
        this.peers.delete(peerKey);
        this._log('forget', `Forgot ${this._peerName(peer)} (${peer.address}) after 2 minutes of silence`);
      }
    } finally {
      this.inFlight.delete(peerKey);
    }
  }

  _link(peer) {
    return peer.link || (peer.link = { pullsOk: 0, pullsFailed: 0, bytesIn: 0, bytesOut: 0, changesIn: 0, rttMs: null, lastRttMs: null, maxRttMs: 0 });
  }

  _applyShared(shared) {
    let changed = false;
    for (const [name, rec] of Object.entries(shared || {})) if (this.store.applyShared(name, rec)) changed = true;
    return changed;
  }

  // ---- peers -------------------------------------------------------------
  _peerKey(address, port) {
    return `${address}:${port}`;
  }

  _ensurePeer(address, port, extra = {}) {
    const k = this._peerKey(address, port);
    if (!this.peers.has(k)) this.peers.set(k, { address, port, addedAt: Date.now(), ...extra });
    else Object.assign(this.peers.get(k), extra);
    return k;
  }

  _sawPeer(address, port, info) {
    if (!address || !port) return;
    const k = this._ensurePeer(address, port);
    const p = this.peers.get(k);
    p.id = info.id;
    p.info = info;
    p.lastSeen = Date.now();
    this._dedupePeers(k, info.id);
  }

  // One station can show up under two addresses (wifi and ethernet). Keep the newest.
  _dedupePeers(keepKey, id) {
    for (const [k, p] of this.peers) if (k !== keepKey && p.id === id && !p.manual) this.peers.delete(k);
  }

  // ---- UDP discovery -----------------------------------------------------
  _startUdp() {
    return new Promise((resolve) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', (err) => { this.emit('error', err); resolve(); });
      sock.on('message', (buf, rinfo) => this._onUdp(buf, rinfo));
      sock.bind(this.udpPort, () => {
        try { sock.setBroadcast(true); } catch { /* not supported */ }
        this.udp = sock;
        resolve();
      });
    });
  }

  _sendUdp(obj) {
    const buf = Buffer.from(JSON.stringify(obj));
    for (const addr of broadcastAddresses()) {
      this.udp.send(buf, this.udpPort, addr, () => {});
    }
  }

  _announce() {
    if (!this.udp || !this.key()) return;
    this._sendUdp({ t: 'n4jhc', v: PROTOCOL, k: keyId(this.key()), id: this.stationId, run: this.run, port: this.port });
  }

  _onUdp(buf, rinfo) {
    let msg;
    try { msg = JSON.parse(buf.toString('utf8')); } catch { return; }
    if (!msg || (msg.t !== 'n4jhc' && msg.t !== 'n4jhc-poke') || msg.run === this.run || (msg.id === this.stationId && !msg.run)) return;
    if (!this.key() || msg.k !== keyId(this.key())) {
      this.stats.udp.foreignKey++;
      if (this.foreign.size < 100 || this.foreign.has(msg.id)) this.foreign.set(msg.id, Date.now());
      return;
    }
    this.foreign.delete(msg.id);
    if (msg.t === 'n4jhc-poke') this.stats.udp.pokesIn++; else this.stats.udp.announcesIn++;
    const k = this._ensurePeer(rinfo.address, Number(msg.port));
    if (msg.t === 'n4jhc-poke' || !this.peers.get(k).lastSeen) this._pullFrom(k);
  }
}

module.exports = { SyncNode, sign, keyId, parseHostPort, broadcastAddresses };
