'use strict';

// The super admin dashboard: a read-only web page that every station serves
// on TCP 47813, so it opens in any browser on the LAN, or from anywhere over
// Tailscale on one station. The station you open it on asks every other
// station it can reach for its status over the signed sync link, so one
// address shows the whole network.
//
// It changes nothing. Logging in takes the settings password, or the event
// key when no settings password is set. Sessions last 12 hours.
//
//   GET  /                 the dashboard page (and its .js/.css)
//   POST /api/login        { password } -> session cookie
//   POST /api/logout
//   GET  /api/status       every station's status (needs a session)
//   GET  /api/contacts     this station's copy of the whole log, newest first
//                         (needs a session; text, band, group, station,
//                         operator, dupes=1 and limit narrow it)
//   GET  /api/history      who edited or deleted contacts, newest first
//                         (needs a session; text, kind, station, operator
//                         and limit narrow it)
//
// The same port serves the tablet entry page under /log (see tablet.js). Either
// one can be off while the other is on.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SESSION_MS = 12 * 60 * 60 * 1000;
const MAX_CONTACTS = 20000;
const COOKIE = 'n4jhc_admin';
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/admin.js': ['admin.js', 'text/javascript; charset=utf-8'],
  '/admin.css': ['admin.css', 'text/css; charset=utf-8'],
  '/favicon.png': ['favicon.png', 'image/png'],
};
const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

// Combine this station's status with every peer's into one picture.
// Exported for tests.
function summarize(self, peerStatuses) {
  const stations = [{ ...self, self: true, reachable: true }];
  const seen = new Set([self.id]);
  for (const p of self.sync?.peers || []) {
    if (seen.has(p.id) || !p.id) continue;
    seen.add(p.id);
    const st = peerStatuses.get(p.id);
    if (st && !st.error) stations.push({ ...st, self: false, reachable: true, via: { address: p.address, port: p.port } });
    else {
      // Not answering: show what this station last knew about it.
      stations.push({
        id: p.id, self: false, reachable: false, statusError: st?.error || (p.online ? 'No status' : 'Offline'),
        station: { name: p.name, operator: p.operator, band: p.band, mode: p.mode, role: p.role },
        vector: p.vector || {}, lastSeen: p.lastSeen, via: { address: p.address, port: p.port },
      });
    }
  }
  // Stations that other stations know but this one doesn't (e.g. a split network).
  for (const s of stations.slice()) {
    for (const p of s.sync?.peers || []) {
      if (!p.id || seen.has(p.id)) continue;
      seen.add(p.id);
      stations.push({
        id: p.id, self: false, reachable: false, statusError: `Only seen by ${s.station?.name || s.id.slice(0, 8)}`,
        station: { name: p.name, operator: p.operator, band: p.band, mode: p.mode, role: p.role },
        vector: p.vector || {}, lastSeen: p.lastSeen, via: { address: p.address, port: p.port },
      });
    }
  }
  // The union of every station's sync vector: what a fully caught-up station holds.
  const union = {};
  for (const s of stations) for (const [o, seq] of Object.entries(s.vector || {})) union[o] = Math.max(union[o] || 0, seq);
  for (const s of stations) {
    let behind = 0;
    for (const [o, seq] of Object.entries(union)) behind += Math.max(0, seq - ((s.vector || {})[o] || 0));
    s.behind = behind;
  }
  return { at: Date.now(), viewer: self.id, union, totalChanges: Object.values(union).reduce((a, b) => a + b, 0), stations };
}

// Ask every station in reach for its status, and combine them with this one's.
async function gatherStations(sync, self) {
  const results = new Map();
  await Promise.all(sync.onlinePeerKeys().map(async (k) => {
    const peer = sync.peers.get(k);
    try { results.set(peer.id, await sync.fetchStatus(k)); } catch (err) { results.set(peer.id, { error: err.name === 'TimeoutError' ? 'No answer' : err.message }); }
  }));
  return summarize(self, results);
}

function startAdminServer({ port = 47813, host = '0.0.0.0', sync, localStatus, contacts, history, checkPassword, staticDir, adminOn = () => true, tablet = null }) {
  const sessions = new Map(); // token -> expires
  const failures = new Map(); // ip -> [times]
  const loginLog = []; // recent login attempts, for the security panel
  let cache = null;

  function sessionOk(req) {
    const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`).exec(req.headers.cookie || '');
    if (!m) return false;
    const exp = sessions.get(m[1]);
    if (!exp || exp < Date.now()) { sessions.delete(m[1]); return false; }
    return true;
  }

  function note(ip, ok, why) {
    loginLog.push({ at: Date.now(), ip, ok, why: why || '' });
    while (loginLog.length > 30) loginLog.shift();
  }

  async function gather() {
    if (cache && Date.now() - cache.at < 1500) return cache.value;
    const value = await gatherStations(sync, { ...localStatus(), admin: { port: server.address().port, logins: loginLog.slice().reverse(), sessions: sessions.size } });
    cache = { at: Date.now(), value };
    return value;
  }

  function readBody(req, limit = 4096) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > limit) { req.destroy(); reject(new Error('too big')); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const url = new URL(req.url, 'http://x');
    const send = (code, obj, extra = {}) => {
      res.writeHead(code, { ...SECURITY_HEADERS, 'content-type': 'application/json', ...extra });
      res.end(JSON.stringify(obj));
    };
    try {
      if (tablet && (url.pathname === '/log' || url.pathname.startsWith('/log/'))) return await tablet.handle(req, res, url, ip);
      if (!adminOn()) return send(404, { ok: false, error: 'Not found' });
      if (req.method === 'GET' && STATIC[url.pathname]) {
        const [file, type] = STATIC[url.pathname];
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': type });
        res.end(fs.readFileSync(path.join(staticDir, file)));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/login') {
        const now = Date.now();
        const recent = (failures.get(ip) || []).filter((t) => now - t < 60000);
        if (recent.length >= 5) { note(ip, false, 'too many tries'); return send(429, { ok: false, error: 'Too many wrong passwords. Wait a minute.' }); }
        let pw = '';
        try { pw = String(JSON.parse(await readBody(req)).password || ''); } catch { return send(400, { ok: false, error: 'Bad request' }); }
        const check = checkPassword(pw);
        if (!check.ok) {
          recent.push(now);
          failures.set(ip, recent);
          note(ip, false, check.reason || 'wrong password');
          return send(403, { ok: false, error: check.reason || 'Wrong password' });
        }
        failures.delete(ip);
        const token = crypto.randomBytes(32).toString('hex');
        sessions.set(token, now + SESSION_MS);
        for (const [t, exp] of sessions) if (exp < now) sessions.delete(t);
        note(ip, true);
        return send(200, { ok: true }, { 'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}` });
      }
      if (req.method === 'POST' && url.pathname === '/api/logout') {
        const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`).exec(req.headers.cookie || '');
        if (m) sessions.delete(m[1]);
        return send(200, { ok: true }, { 'set-cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
      }
      if (req.method === 'GET' && url.pathname === '/api/status') {
        if (!sessionOk(req)) return send(401, { ok: false, error: 'Log in first' });
        return send(200, { ok: true, value: await gather() });
      }
      if (req.method === 'GET' && url.pathname === '/api/contacts') {
        if (!sessionOk(req)) return send(401, { ok: false, error: 'Log in first' });
        const p = url.searchParams;
        const get = (k) => (p.get(k) || '').slice(0, 100);
        const limit = Math.min(MAX_CONTACTS, Math.max(1, Math.floor(Number(p.get('limit'))) || 200));
        return send(200, { ok: true, value: contacts({ text: get('text'), band: get('band'), group: get('group'), station: get('station'), operator: get('operator'), dupesOnly: p.get('dupes') === '1', limit }) });
      }
      if (req.method === 'GET' && url.pathname === '/api/history') {
        if (!sessionOk(req)) return send(401, { ok: false, error: 'Log in first' });
        const p = url.searchParams;
        const get = (k) => (p.get(k) || '').slice(0, 100);
        const limit = Math.min(MAX_CONTACTS, Math.max(1, Math.floor(Number(p.get('limit'))) || 200));
        return send(200, { ok: true, value: history({ text: get('text'), kind: get('kind'), station: get('station'), operator: get('operator'), limit }) });
      }
      return send(404, { ok: false, error: 'Not found' });
    } catch (err) {
      return send(500, { ok: false, error: err.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve({ port: server.address().port, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }) });
    });
  });
}

module.exports = { startAdminServer, gatherStations, summarize };
