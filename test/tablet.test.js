'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const { LogStore } = require('../src/core/log-store');
const { startAdminServer } = require('../src/net/admin-server');
const { Tablet, newTabletCode, bandClash } = require('../src/net/tablet');

const SRC = path.join(__dirname, '..', 'src');

async function setup(t, { adminOn = true } = {}) {
  const store = new LogStore(':memory:');
  const cfg = { on: true, code: '123456' };
  const ev = { eventId: 'FD2027', eventName: 'ARRL Field Day', bannedModes: ['FT8'] };
  const others = [];
  store.setEventContext(() => ({ id: ev.eventId }));
  let changes = 0;
  const tablet = new Tablet({ store, config: () => cfg, eventInfo: () => ev, others: () => others, hosts: () => ['http://10.0.0.2:47813'], onChange: () => { changes++; }, staticDir: path.join(SRC, 'tablet') });
  const srv = await startAdminServer({ port: 0, host: '127.0.0.1', adminOn: () => adminOn, tablet, staticDir: path.join(SRC, 'admin'), checkPassword: () => ({ ok: false }) });
  t.after(async () => { await srv.close(); store.close(); });
  const base = `http://127.0.0.1:${srv.port}`;
  const me = { id: crypto.randomUUID(), name: 'Tablet 1', operator: 'k4abc', band: '40m', mode: 'CW' };
  const api = async (route, body, code = '123456') => {
    const res = await fetch(`${base}/log/api/${route}`, { headers: code ? { authorization: `Bearer ${code}` } : {}, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: res.status, headers: res.headers, ...(await res.json()) };
  };
  const contact = (extra = {}) => ({ id: crypto.randomUUID(), tablet: me, eventId: 'FD2027', call: 'w1aw', class: '3a', section: 'ct', band: '40m', mode: 'CW', age_ms: 0, ...extra });
  return { store, cfg, ev, others, tablet, base, me, api, contact, changes: () => changes };
}

test('a tablet logs a contact once, however often it sends it', async (t) => {
  const s = await setup(t);
  const c = s.contact({ age_ms: 600000 });
  const r = await s.api('log', c);
  assert.equal(r.status, 200);
  assert.equal(r.value.newSection, true);
  assert.equal(r.value.existed, false);
  assert.equal((await s.api('log', c)).value.existed, true);
  assert.equal(s.changes(), 1);
  const [q, ...more] = s.store.allQsos();
  assert.equal(more.length, 0);
  assert.deepEqual([q.id, q.call, q.class, q.section, q.operator, q.station_name, q.station_id], [c.id, 'W1AW', '3A', 'CT', 'K4ABC', 'Tablet 1', `tablet-${s.me.id}`]);
  assert.ok(Math.abs(Date.now() - 600000 - q.ts_epoch) < 5000, 'the time is when it was logged, not when it was sent');
  assert.equal((await s.api('log', s.contact())).value.dupe, true);
});

test('the same contact sent to two stations is one contact once they sync', async (t) => {
  const a = await setup(t);
  const b = await setup(t);
  const c = a.contact();
  await a.api('log', c);
  await b.api('log', c);
  for (const ch of a.store.changesSince(b.store.syncVector())) b.store.applyChange(ch);
  for (const ch of b.store.changesSince(a.store.syncVector())) a.store.applyChange(ch);
  assert.equal(a.store.allQsos().length, 1);
  assert.deepEqual(a.store.allQsos(), b.store.allQsos());
});

test('mistakes are refused with the box they are in', async (t) => {
  const s = await setup(t);
  const bad = await s.api('log', s.contact({ section: 'XX' }));
  assert.deepEqual([bad.status, bad.field], [422, 'section']);
  assert.equal((await s.api('log', s.contact({ eventId: 'WFD2027' }))).status, 422);
  assert.equal((await s.api('log', s.contact({ id: 'x' }))).ok, false);
  assert.equal((await s.api('log', null)).status, 404);
  assert.equal(s.store.allQsos().length, 0);
});

test('a tablet corrects and deletes its own contacts only', async (t) => {
  const s = await setup(t);
  const c = s.contact();
  await s.api('log', c);
  const fixed = await s.api('update', { id: c.id, tablet: s.me, call: 'W1AX', class: '3A', section: 'CT', band: '40m', mode: 'CW' });
  assert.equal(fixed.value.qso.call, 'W1AX');
  assert.equal(s.store.getQso(c.id).operator, 'K4ABC');
  const theirs = s.store.logQso({ call: 'K1AAA', class: '1D', section: 'TN', band: '20m', mode: 'SSB' }, { name: 'Station 1' });
  assert.equal((await s.api('delete', { id: theirs.id, tablet: s.me })).status, 422);
  assert.equal((await s.api('update', { id: theirs.id, tablet: s.me, call: 'K1BBB' })).status, 422);
  assert.equal((await s.api('delete', { id: c.id, tablet: s.me })).status, 200);
  assert.deepEqual(s.store.allQsos().map((q) => q.call), ['K1AAA']);
  assert.ok(s.store.history().every((h) => h.station === 'Tablet 1' && h.by === 'K4ABC'));
});

test('the state lists this tablet\'s contacts, other stations and a band clash', async (t) => {
  const s = await setup(t);
  await s.api('log', s.contact());
  s.store.logQso({ call: 'K1AAA', class: '1D', section: 'TN', band: '20m', mode: 'SSB' }, { name: 'Station 1' });
  s.others.push({ name: 'Station 2', operator: 'N4JHC', band: '40m', mode: 'CW', role: 'main' });
  const { value } = await s.api(`state?${new URLSearchParams(s.me)}`);
  assert.deepEqual(value.mine.map((q) => q.call), ['W1AW']);
  assert.equal(value.qsos, 2);
  assert.deepEqual(value.clash, { name: 'Station 2', operator: 'N4JHC' });
  assert.deepEqual(value.hosts, ['http://10.0.0.2:47813']);
  assert.deepEqual(s.tablet.inUse().map((x) => [x.name, x.operator, x.band]), [['Tablet 1', 'K4ABC', '40m']]);
  assert.equal((await s.api('check?call=w1aw&band=40m&mode=CW')).value.dupe, true);
  assert.equal(bandClash({ band: '40m', mode: 'SSB', role: 'main' }, s.others), null);
  assert.equal(bandClash({ band: '40m', mode: 'CW', role: 'gota' }, s.others), null);
});

test('nothing works without the code, or while it is off', async (t) => {
  const s = await setup(t);
  assert.equal((await fetch(`${s.base}/log`)).status, 200);
  assert.equal((await s.api('state', null, '')).status, 401);
  assert.equal((await s.api('log', s.contact(), '000000')).status, 401);
  assert.equal(s.store.allQsos().length, 0);
  // Another station's page may ask, code in hand.
  const pre = await fetch(`${s.base}/log/api/log`, { method: 'OPTIONS' });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-headers'), /authorization/);
  for (let i = 0; i < 9; i++) await s.api('state', null, '000000');
  assert.equal((await s.api('state')).status, 429);
  s.cfg.on = false;
  assert.equal((await fetch(`${s.base}/log`)).status, 404);
  assert.equal((await s.api('state')).status, 404);
  assert.match(newTabletCode(), /^\d{6}$/);
});

test('the admin page can be off while tablets log', async (t) => {
  const s = await setup(t, { adminOn: false });
  assert.equal((await fetch(`${s.base}/`)).status, 404);
  assert.equal((await fetch(`${s.base}/api/login`, { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await fetch(`${s.base}/log`)).status, 200);
});
