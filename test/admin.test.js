'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { listContacts } = require('../src/core/contacts');
const { listHistory } = require('../src/core/history');
const { LogStore } = require('../src/core/log-store');
const { SyncNode } = require('../src/net/sync-node');
const { startAdminServer, summarize } = require('../src/net/admin-server');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await wait(50); }
  return false;
}
const qso = (call) => ({ call, class: '2A', section: 'TN', band: '20m', mode: 'SSB' });

async function station(name, key) {
  const store = new LogStore(':memory:');
  const cfg = { eventKey: key, manualPeers: [] };
  const node = new SyncNode({
    store, getConfig: () => cfg, stationInfo: () => ({ name }), port: 0, discovery: false, pullEveryMs: 150,
    statusInfo: () => ({ id: store.stationId, vector: store.syncVector(), station: { name }, sync: node.adminStats(), log: { qsos: store.allQsos().length } }),
  });
  await node.start();
  return { store, cfg, node, name };
}

test('admin page: login, every station in one status, refused keys counted', async () => {
  const a = await station('A', 'k1');
  const b = await station('B', 'k1');
  const intruder = await station('X', 'other-key');
  a.cfg.manualPeers = [`127.0.0.1:${b.node.port}`];
  b.cfg.manualPeers = [`127.0.0.1:${a.node.port}`];
  intruder.cfg.manualPeers = [`127.0.0.1:${a.node.port}`];
  const admin = await startAdminServer({
    port: 0, host: '127.0.0.1', sync: a.node,
    localStatus: () => ({ id: a.store.stationId, vector: a.store.syncVector(), station: { name: 'A' }, sync: a.node.adminStats(), log: { qsos: a.store.allQsos().length } }),
    contacts: (filter) => listContacts(a.store.allQsos(), filter),
    history: (filter) => listHistory(a.store.history(), filter),
    checkPassword: (pw) => (pw === 'secret' ? { ok: true } : { ok: false, reason: 'Wrong password' }),
    staticDir: path.join(__dirname, '..', 'src', 'admin'),
  });
  const base = `http://127.0.0.1:${admin.port}`;
  try {
    b.store.logQso(qso('K1AAA'));
    assert.ok(await until(() => a.store.allQsos().length === 1));

    // The page itself is public; the data is not.
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await fetch(`${base}/favicon.png`)).headers.get('content-type'), 'image/png');
    assert.equal((await fetch(`${base}/api/status`)).status, 401);
    assert.equal((await fetch(`${base}/api/contacts`)).status, 401);
    assert.equal((await fetch(`${base}/api/history`)).status, 401);

    const bad = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ password: 'nope' }) });
    assert.equal(bad.status, 403);
    const good = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ password: 'secret' }) });
    assert.equal(good.status, 200);
    const cookie = good.headers.get('set-cookie').split(';')[0];
    assert.match(good.headers.get('set-cookie'), /HttpOnly/);

    // The intruder's pulls are refused and counted on A.
    assert.ok(await until(() => a.node.stats.rejected.count > 0));

    let v;
    assert.ok(await until(async () => {
      const r = await fetch(`${base}/api/status`, { headers: { cookie } });
      v = (await r.json()).value;
      return v.stations.length === 2 && v.stations.every((s) => s.reachable);
    }), 'both stations reachable in one status');
    const sb = v.stations.find((s) => s.station.name === 'B');
    assert.equal(sb.log.qsos, 1);
    assert.ok(v.stations.every((s) => s.behind === 0));
    const link = v.stations.find((s) => s.self).sync.peers[0];
    assert.ok(link.link.pullsOk > 0 && link.link.rttMs != null);
    assert.ok(v.stations.find((s) => s.self).sync.stats.rejected.recent[0].reason.includes('event key'));
    assert.ok(v.admin === undefined && v.stations[0].admin.logins.length === 2, 'login attempts recorded');

    // A contact logged on B is listed on A's page.
    const list = await (await fetch(`${base}/api/contacts?text=k1a&band=20m`, { headers: { cookie } })).json();
    assert.deepEqual(list.value.rows.map((q) => q.call), ['K1AAA']);

    // B deletes it: A's page says who did it, and where.
    b.store.deleteQso(b.store.allQsos()[0].id, { name: 'B', operator: 'N4JHC' });
    assert.ok(await until(() => a.store.allQsos().length === 0));
    const edits = await (await fetch(`${base}/api/history?kind=delete`, { headers: { cookie } })).json();
    assert.deepEqual(edits.value.rows.map((e) => [e.call, e.kind, e.by, e.station]), [['K1AAA', 'delete', 'N4JHC', 'B']]);

    // Too many wrong passwords from one address are slowed down.
    for (let i = 0; i < 5; i++) await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ password: 'x' }) });
    assert.equal((await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ password: 'secret' }) })).status, 429);
  } finally {
    await admin.close();
    for (const s of [a, b, intruder]) { await s.node.stop(); s.store.close(); }
  }
});

test('summarize counts how far behind each station is', () => {
  const self = { id: 'a', vector: { a: 5, b: 3 }, sync: { peers: [{ id: 'b', online: true }, { id: 'c', online: false, name: 'C', vector: { a: 1 } }] } };
  const statuses = new Map([['b', { id: 'b', vector: { a: 4, b: 7 }, sync: { peers: [] } }]]);
  const v = summarize(self, statuses);
  const by = Object.fromEntries(v.stations.map((s) => [s.id, s]));
  assert.equal(by.a.behind, 4);
  assert.equal(by.b.behind, 1);
  assert.equal(by.c.behind, 4 + 7);
  assert.equal(by.c.reachable, false);
  assert.equal(v.totalChanges, 12);
});
