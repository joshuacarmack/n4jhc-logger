'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LogStore } = require('../src/core/log-store');
const { Uploader } = require('../src/net/uploader');
const { buildStats } = require('../src/core/stats');

function setup() {
  let t = Date.parse('2026-06-27T18:00:00Z');
  const store = new LogStore(':memory:', { now: () => (t += 1000) });
  const event = { year: 2027, call: 'W4TRC', class: '3A', section: 'TN', power: 'low', gotaCall: '' };
  const posts = [];
  let fail = false;
  const fetchImpl = async (url, opts) => {
    posts.push({ url, auth: opts.headers.authorization, body: JSON.parse(opts.body) });
    if (fail) return { ok: false, status: 503, text: async () => 'down' };
    return { ok: true, status: 200, text: async () => '{"ok":true}' };
  };
  const cfg = { url: 'https://dash.example/', secret: 's3cret', event, station: { name: 'S1', operator: 'N4JHC', band: '20m', mode: 'SSB', role: 'main' } };
  const up = new Uploader({ store, getConfig: () => ({ ...cfg, stats: buildStats(store.allQsos(), event) }), fetchImpl });
  return { store, up, posts, setFail: (v) => { fail = v; }, cfg };
}

const qso = (call, band = '20m', mode = 'SSB') => ({ call, class: '2A', section: 'CT', band, mode });

test('sends event, station and QSOs in the dashboard format', async () => {
  const { store, up, posts } = setup();
  store.logQso(qso('K1ABC'), { operator: 'N4JHC', name: 'S1' });
  store.logQso(qso('W5XYZ', '40m', 'CW'), { operator: 'N4JHC' });
  await up.tick();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, 'https://dash.example/ingest');
  assert.equal(posts[0].auth, 'Bearer s3cret');
  const [ev, st, a, b] = posts[0].body.events;
  assert.equal(ev.op, 'event');
  assert.deepEqual([ev.event.id, ev.event.power_mult, ev.event.bonus], ['FD2027', 2, 0]);
  assert.equal(st.op, 'station');
  assert.equal(a.op, 'upsert');
  assert.match(a.qso.ts, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(a.qso.ts_epoch, Math.floor(Date.parse(a.qso.ts.replace(' ', 'T') + 'Z') / 1000));
  assert.equal(a.qso.points, 1);
  assert.equal(b.qso.points, 2);
  assert.ok(Number.isSafeInteger(a.qso.rev) && b.qso.rev > a.qso.rev);
  assert.equal(up.status.state, 'ok');
  // Nothing new: nothing is sent.
  await up.tick();
  assert.equal(posts.length, 1);
});

test('keeps its queue through an outage and sends deletes with a higher rev', async () => {
  const { store, up, posts, setFail } = setup();
  const q = store.logQso(qso('K1ABC'));
  await up.tick();
  setFail(true);
  store.deleteQso(q.id);
  store.logQso(qso('K2DEF'));
  await up.tick();
  assert.equal(up.status.state, 'error');
  assert.equal(up.status.pending, 2);
  setFail(false);
  await up.tick();
  const last = posts.at(-1).body.events;
  const del = last.find((e) => e.op === 'delete');
  assert.ok(del && del.id === q.id);
  assert.ok(del.rev > posts[0].body.events[2].qso.rev);
  assert.ok(last.find((e) => e.op === 'upsert' && e.qso.call === 'K2DEF'));
  assert.equal(up.status.pending, 0);
});

test('re-sends a QSO when it becomes a dupe after logs merge', async () => {
  const { store, up, posts } = setup();
  const other = new LogStore(':memory:', { now: () => Date.parse('2026-06-27T17:00:00Z') });
  store.logQso(qso('K1ABC'));
  await up.tick();
  // An earlier QSO with the same call arrives from a station that was cut off.
  for (const c of other.changesSince({})) store.applyChange(c);
  other.logQso(qso('K1ABC'));
  for (const c of other.changesSince({})) store.applyChange(c);
  await up.tick();
  const ups = posts.at(-1).body.events.filter((e) => e.op === 'upsert');
  const mine = ups.find((e) => e.qso.ts.startsWith('2026-06-27 18'));
  assert.ok(mine, 'our QSO is sent again');
  assert.equal(mine.qso.is_dupe, 1);
  assert.equal(mine.qso.points, 0);
});

test('does nothing until a URL and secret are set', async () => {
  const { up, posts, cfg } = setup();
  cfg.secret = '';
  await up.tick();
  assert.equal(posts.length, 0);
  assert.equal(up.status.state, 'off');
});

test('repeats the heartbeat and event settings only when due or changed', async () => {
  const { up, posts, cfg, setFail } = setup();
  let t = 1000000;
  up.now = () => t;
  const ops = () => posts.at(-1).body.events.map((e) => e.op);
  cfg.chosen = 123;
  await up.tick();
  assert.equal(posts[0].body.events[0].event.chosen, 123);
  t += 60000; await up.tick();
  assert.equal(posts.length, 1);
  cfg.station = { ...cfg.station, band: '40m' };
  setFail(true); await up.tick(); // not counted as sent
  setFail(false); await up.tick();
  assert.deepEqual([posts.length, ops()], [3, ['station']]);
  t += 2 * 60000; await up.tick();
  assert.deepEqual([posts.length, ops()], [4, ['station']]);
  t += 10 * 60000; await up.tick();
  assert.deepEqual(ops(), ['event', 'station']);
  cfg.event = { ...cfg.event, class: '4A' }; await up.tick();
  assert.deepEqual(ops(), ['event']);
});
