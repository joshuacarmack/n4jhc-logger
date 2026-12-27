'use strict';

// Logging from a tablet or phone: a spare entry page for when a laptop dies.
// Every station serves it at /log on the admin port (TCP 47813) once it is
// turned on in Setup. The page logs into that station, which syncs the contact
// to the others like any it logged itself.
//
//   GET  /log               the page (and /log/tablet.js, /log/tablet.css)
//   GET  /log/api/state     the event, bands, operators, this tablet's contacts
//   GET  /log/api/check     is this call a dupe, and calls like it
//   POST /log/api/log       log a contact
//   POST /log/api/update    correct a contact this tablet logged
//   POST /log/api/delete    delete one
//
// The API needs the tablet code, sent as a bearer token. The code is a shared
// setting, so when the station a tablet uses goes down, the page carries on with
// another one from `hosts`. That is a different web origin, hence the CORS
// headers; there are no cookies, so other pages gain nothing from them.
//
// A tablet makes up the id of each contact and keeps the contact until a station
// has confirmed it. Sending it again, even to another station, logs it once.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ValidationError, GENERAL_FIELDS } = require('../core/log-store');
const { normalizeCall } = require('../core/callsign');
const { getMode } = require('../core/bands');
const { findDupes } = require('../core/scoring');

const STATIC = {
  '/log': ['index.html', 'text/html; charset=utf-8'],
  '/log/tablet.js': ['tablet.js', 'text/javascript; charset=utf-8'],
  '/log/tablet.css': ['tablet.css', 'text/css; charset=utf-8'],
};
const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  // connect-src allows the other stations, whose addresses are not known ahead.
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self' http:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST', 'access-control-max-age': '600' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEEN_MS = 30 * 1000; // the page asks for the state every 5 s
const MAX_WRONG_CODES = 10; // per minute, from one address
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const FIELDS = ['call', 'class', 'section', 'band', 'mode', ...GENERAL_FIELDS];

function newTabletCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function sameCode(a, b) {
  const [x, y] = [a, b].map((v) => crypto.createHash('sha256').update(String(v)).digest());
  return crypto.timingSafeEqual(x, y);
}

// Someone else on the same band and mode, which the contests don't allow. GOTA has its own allowance.
function bandClash(me, others) {
  const group = (m) => (getMode(m) || {}).group;
  if (me.role === 'gota') return null;
  return others.find((o) => o.role !== 'gota' && o.band === me.band && group(o.mode) === group(me.mode)) || null;
}

// config():   { on, code }
// eventInfo(): what the page needs to know about the event (see main.js)
// others(id):  who else is on the air: [{ name, operator, band, mode, role }]
// hosts():     addresses of the other stations that serve this page
// onChange():  called after the log changed
class Tablet {
  constructor({ store, config, eventInfo, others = () => [], hosts = () => [], onChange = () => {}, staticDir }) {
    Object.assign(this, { store, config, eventInfo, others, hosts, onChange, staticDir });
    this.seen = new Map(); // tablet id -> { name, operator, band, mode, role, lastSeen }
    this.wrong = new Map(); // ip -> [times]
  }

  // Tablets logging through this station now.
  inUse() {
    for (const [id, t] of this.seen) if (Date.now() - t.lastSeen > SEEN_MS) this.seen.delete(id);
    return [...this.seen].map(([id, { name, operator, band, mode, role }]) => ({ id, name, operator, band, mode, role }));
  }

  _who(raw) {
    const t = raw && typeof raw === 'object' ? raw : {};
    const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
    if (!UUID.test(t.id)) throw new Error('This tablet has no id. Reload the page');
    return { id: `tablet-${t.id}`, name: text(t.name, 20) || 'Tablet', operator: normalizeCall(text(t.operator, 15)), band: text(t.band, 8), mode: text(t.mode, 8), role: t.role === 'gota' ? 'gota' : 'main' };
  }

  _saw({ id, ...rest }) {
    this.seen.set(id, { ...rest, lastSeen: Date.now() });
  }

  state(who) {
    const ev = this.eventInfo();
    const all = this.store.allQsos();
    const dupes = findDupes(all);
    const clash = bandClash(who, this.others(who.id));
    return {
      ...ev,
      clock: Date.now(),
      hosts: this.hosts(),
      qsos: all.length,
      mine: all.filter((q) => q.station_id === who.id).slice(-30).reverse().map((q) => ({ ...this._pick(q), dupe: dupes.has(q.id) })),
      clash: clash && { name: clash.name, operator: clash.operator },
    };
  }

  _pick(q) {
    return Object.fromEntries(['id', 'ts', 'operator', ...FIELDS].map((k) => [k, q[k]]));
  }

  _input(body) {
    return Object.fromEntries(FIELDS.filter((k) => body[k] !== undefined).map((k) => [k, String(body[k] ?? '').slice(0, 300)]));
  }

  log(body) {
    const who = this._who(body.tablet);
    if (!UUID.test(body.id)) throw new Error('Bad contact id');
    let q = this.store.getQso(body.id);
    if (!q) {
      const ev = this.eventInfo();
      if (body.eventId !== ev.eventId) throw new ValidationError('event', `The log was switched to ${ev.eventName} after this contact. Save it again to put it there`);
      const input = { ...this._input(body), station_id: who.id };
      // How long ago it was logged, so a tablet with a wrong clock does no harm.
      input.ts_epoch = Date.now() - Math.min(MAX_AGE_MS, Math.max(0, Number(body.age_ms) || 0));
      const before = new Set(this.store.allQsos().map((x) => x.section));
      q = this.store.logQso(input, who, body.id);
      this.onChange();
      return { ...this._result(q), existed: false, newSection: Boolean(q.section) && !before.has(q.section) };
    }
    return { ...this._result(q), existed: true, newSection: false };
  }

  _result(q) {
    return { qso: this._pick(q), dupe: findDupes(this.store.allQsos()).has(q.id), banned: (this.eventInfo().bannedModes || []).includes(q.mode) };
  }

  // A tablet may only touch what it logged itself.
  _own(who, id) {
    const q = this.store.getQso(String(id));
    if (!q || q.deleted) throw new ValidationError('id', 'That contact is not in this station\'s log');
    if (q.station_id !== who.id) throw new ValidationError('id', 'That contact was logged on another station');
    return q;
  }

  update(body) {
    const who = this._who(body.tablet);
    const cur = this._own(who, body.id);
    const q = this.store.updateQso(cur.id, this._input(body), who);
    this.onChange();
    return this._result(q);
  }

  remove(body) {
    const who = this._who(body.tablet);
    const cur = this._own(who, body.id);
    this.store.deleteQso(cur.id, who);
    this.onChange();
    return true;
  }

  async handle(req, res, url, ip) {
    const send = (code, obj) => {
      res.writeHead(code, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-type': 'application/json', ...CORS });
      res.end(obj === undefined ? '' : JSON.stringify(obj));
    };
    const { on, code } = this.config();
    if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
      if (!on || !code) {
        res.writeHead(404, { ...PAGE_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
        return res.end('Logging from a tablet is off. Turn it on in the logger: Setup > Tablet.');
      }
      const [file, type] = STATIC[url.pathname];
      res.writeHead(200, { ...PAGE_HEADERS, 'content-type': type });
      return res.end(fs.readFileSync(path.join(this.staticDir, file)));
    }
    if (!url.pathname.startsWith('/log/api/')) return send(404, { ok: false, error: 'Not found' });
    if (req.method === 'OPTIONS') return send(204);
    if (!on || !code) return send(404, { ok: false, error: 'Logging from a tablet is off' });

    const now = Date.now();
    const wrong = (this.wrong.get(ip) || []).filter((t) => now - t < 60000);
    if (wrong.length >= MAX_WRONG_CODES) return send(429, { ok: false, error: 'Too many wrong codes. Wait a minute.' });
    const given = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
    if (!given || !sameCode(given[1], code)) {
      if (given) { wrong.push(now); this.wrong.set(ip, wrong); }
      return send(401, { ok: false, error: 'Wrong tablet code' });
    }

    try {
      const p = url.searchParams;
      const route = `${req.method} ${url.pathname.slice('/log/api/'.length)}`;
      if (route === 'GET state') {
        const who = this._who(Object.fromEntries(p));
        this._saw(who);
        return send(200, { ok: true, value: this.state(who) });
      }
      if (route === 'GET check') return send(200, { ok: true, value: this.store.checkCall((p.get('call') || '').slice(0, 20), p.get('band'), (getMode(p.get('mode')) || {}).group, p.get('role') === 'gota' ? 'gota' : 'main') });
      const write = { 'POST log': this.log, 'POST update': this.update, 'POST delete': this.remove }[route];
      if (!write) return send(404, { ok: false, error: 'Not found' });
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { return send(400, { ok: false, error: 'Bad request' }); }
      if (!body || typeof body !== 'object') return send(400, { ok: false, error: 'Bad request' });
      return send(200, { ok: true, value: write.call(this, body) });
    } catch (err) {
      // 422: sending the same thing again won't help. Anything else may be tried again.
      if (err instanceof ValidationError) return send(422, { ok: false, field: err.field, error: err.message });
      return send(500, { ok: false, error: err.message });
    }
  }
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { req.destroy(); reject(new Error('too big')); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

module.exports = { Tablet, newTabletCode, bandClash };
