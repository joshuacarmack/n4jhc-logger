'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LogStore } = require('../src/core/log-store');
const { SyncNode, parseHostPort } = require('../src/net/sync-node');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(50); }
  return false;
}

// Three stations on localhost, each told about the others by port (no UDP).
async function cluster(n = 3, key = 'fd-secret', stores = []) {
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const store = stores[i] || new LogStore(':memory:');
    const cfg = { eventKey: key, manualPeers: [] };
    const node = new SyncNode({ store, getConfig: () => cfg, stationInfo: () => ({ name: `S${i + 1}` }), port: 0, discovery: false, pullEveryMs: 200 });
    await node.start();
    nodes.push({ store, cfg, node });
  }
  for (const a of nodes) a.cfg.manualPeers = nodes.filter((b) => b !== a).map((b) => `127.0.0.1:${b.node.port}`);
  return nodes;
}

async function shutdown(nodes) {
  for (const x of nodes) { await x.node.stop(); x.store.close(); }
}

const qso = (call, band = '20m', mode = 'SSB') => ({ call, class: '2A', section: 'TN', band, mode });

test('QSOs logged on any station reach every station', async () => {
  const nodes = await cluster(3);
  try {
    nodes[0].store.logQso(qso('K1AAA'));
    nodes[1].store.logQso(qso('K2BBB'));
    nodes[2].store.logQso(qso('K3CCC'));
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 3)), 'all stations have 3 QSOs');
    // An edit and a delete propagate too.
    const q = nodes[0].store.allQsos().find((r) => r.call === 'K2BBB');
    nodes[0].store.updateQso(q.id, { section: 'KY' });
    nodes[2].store.deleteQso(nodes[2].store.allQsos().find((r) => r.call === 'K3CCC').id);
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 2 && x.store.allQsos().find((r) => r.call === 'K2BBB').section === 'KY')));
  } finally { await shutdown(nodes); }
});

test('an unplugged station keeps logging and catches up when it returns', async () => {
  const nodes = await cluster(3);
  try {
    nodes[0].store.logQso(qso('K1AAA'));
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 1)));
    // Pull the plug on station 3.
    const port3 = nodes[2].node.port;
    await nodes[2].node.stop();
    nodes[0].store.logQso(qso('K4DDD'));
    nodes[2].store.logQso(qso('K5EEE', '40m')); // logged while offline
    nodes[2].store.logQso(qso('K4DDD')); // same call, same band and mode: a dupe once logs meet
    assert.ok(await until(() => nodes[1].store.allQsos().length === 2));
    assert.equal(nodes[2].store.allQsos().length, 3);
    // Plug it back in on the same port.
    nodes[2].node.port = port3;
    await nodes[2].node.start();
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 4)), 'everyone has all 4');
    const recent = nodes[1].store.recent(10);
    assert.equal(recent.filter((r) => r.dupe).length, 1, 'the later K4DDD is flagged as a dupe');
  } finally { await shutdown(nodes); }
});

test('shared settings spread to every station', async () => {
  const nodes = await cluster(2);
  try {
    nodes[1].store.setShared('event', { call: 'W4TRC', class: '3A' });
    assert.ok(await until(() => nodes[0].store.getShared('event')?.class === '3A'));
  } finally { await shutdown(nodes); }
});

test('a station with the wrong event key gets nothing', async () => {
  const nodes = await cluster(2);
  try {
    nodes[1].cfg.eventKey = 'other-event';
    nodes[0].store.logQso(qso('K1AAA'));
    await wait(800);
    assert.equal(nodes[1].store.allQsos().length, 0);
    assert.match(nodes[1].node.peerList()[0].lastError, /Event key/);
  } finally { await shutdown(nodes); }
});

test('stopping does not wait for a connection that never sends anything', async () => {
  const [a] = await cluster(1);
  const idle = net.connect(a.node.port, '127.0.0.1');
  idle.on('error', () => {});
  await new Promise((r) => idle.once('connect', r));
  await wait(50); // let the server accept it
  const stopped = a.node.stop().then(() => true);
  assert.ok(await Promise.race([stopped, wait(2000).then(() => false)]), 'stopped within 2 seconds');
  idle.destroy();
  a.store.close();
});

test('parses manual peer addresses', () => {
  assert.deepEqual(parseHostPort('192.168.1.20', 47812), { address: '192.168.1.20', port: 47812 });
  assert.deepEqual(parseHostPort('192.168.1.20:5000', 47812), { address: '192.168.1.20', port: 5000 });
});

const calls = (store) => store.allQsos().map((q) => q.call).sort();

// Everyone holds the same, and nothing has been sent for a while. Requests that
// crossed on a slow computer can still bring the same contacts once more.
async function settled(nodes, quietMs = 600) {
  const state = () => JSON.stringify(nodes.map((x) => x.node.stats.served.changes));
  const vector = (x) => JSON.stringify(Object.entries(x.store.syncVector()).sort());
  let last = state();
  let since = Date.now();
  return until(() => {
    if (state() !== last || nodes.some((x) => vector(x) !== vector(nodes[0]))) { last = state(); since = Date.now(); }
    return Date.now() - since >= quietMs;
  }, 15000);
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n4jhc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A log with two contacts, and `n` copies of its file.
function copies(t, n, options = () => ({})) {
  const dir = tempDir(t);
  const first = new LogStore(path.join(dir, '0.sqlite'), options(0));
  first.logQso(qso('K1AAA'));
  first.logQso(qso('K1BBB'));
  first.close();
  for (let i = 1; i < n; i++) fs.copyFileSync(path.join(dir, '0.sqlite'), path.join(dir, `${i}.sqlite`));
  return Array.from({ length: n }, (_, i) => new LogStore(path.join(dir, `${i}.sqlite`), options(i)));
}

test('a log folder copied to another computer becomes its own station', async (t) => {
  const [a, b] = copies(t, 2, (i) => ({ machine: `pc${i}` }));
  assert.equal(a.copied, false);
  assert.equal(b.copied, true);
  assert.notEqual(a.stationId, b.stationId);
  a.logQso(qso('K2AAA')); b.logQso(qso('K2BBB'));
  const nodes = await cluster(3, 'fd-secret', [a, b]);
  try {
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 4)), 'all four contacts everywhere');
  } finally { await shutdown(nodes); }
});

test('the same computer keeps its station id, and so does one that will not say which it is', (t) => {
  const file = path.join(tempDir(t), 'log.sqlite');
  const ids = ['pc1', 'pc1', null, 'pc1'].map((machine) => { const s = new LogStore(file, { machine }); const id = s.stationId; s.close(); return id; });
  assert.equal(new Set(ids).size, 1);
});

test('two copies already running with one station id sort themselves out and lose nothing', async (t) => {
  const [a, b] = copies(t, 2);
  assert.equal(a.stationId, b.stationId);
  const nodes = await cluster(3, 'fd-secret', [a, b]);
  const [, , c] = nodes;
  const all = nodes.map((x) => x.cfg.manualPeers);
  try {
    // The third station first meets one copy, then the other, whose new contacts have the same numbers.
    for (const x of nodes) x.cfg.manualPeers = [];
    a.logQso(qso('K2AAA'));
    b.logQso(qso('K2BBB')); b.logQso(qso('K2CCC'));
    a.updateQso(a.allQsos().find((q) => q.call === 'K1AAA').id, { section: 'KY' });
    c.cfg.manualPeers = [`127.0.0.1:${nodes[0].node.port}`];
    assert.ok(await until(() => c.store.allQsos().length === 3));
    nodes.forEach((x, i) => { x.cfg.manualPeers = all[i]; });
    const want = ['K1AAA', 'K1BBB', 'K2AAA', 'K2BBB', 'K2CCC'];
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 5)), JSON.stringify(nodes.map((x) => calls(x.store))));
    for (const x of nodes) {
      assert.deepEqual(calls(x.store), want);
      assert.equal(x.store.allQsos().find((q) => q.call === 'K1AAA').section, 'KY');
      assert.equal(x.store.history().length, 1, 'the one edit is listed once');
    }
    assert.equal(new Set(nodes.map((x) => x.store.stationId)).size, 3);
    // It settles: the ids stop changing, and nothing is sent over and over.
    assert.ok(await settled(nodes));
    const ids = nodes.map((x) => x.store.stationId);
    const served = nodes.map((x) => x.node.stats.served.changes);
    await wait(700);
    assert.deepEqual(nodes.map((x) => x.store.stationId), ids);
    assert.deepEqual(nodes.map((x) => x.node.stats.served.changes), served);
    a.logQso(qso('K9ZZZ'));
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 6)));
  } finally { await shutdown(nodes); }
});

test('a log put back from an older backup gets its contacts back and keeps the new ones', async (t) => {
  const [old, now] = copies(t, 2);
  now.logQso(qso('K2AAA')); now.logQso(qso('K2BBB'));
  const other = new LogStore(':memory:');
  for (const ch of now.changesSince({})) other.applyChange(ch);
  now.close();
  old.logQso(qso('K3NEW')); // logged before it sees the other station
  const nodes = await cluster(2, 'fd-secret', [old, other]);
  try {
    assert.ok(await until(() => nodes.every((x) => x.store.allQsos().length === 5)), JSON.stringify(nodes.map((x) => calls(x.store))));
  } finally { await shutdown(nodes); }
});

test('two stations changing different entries of a shared list at once both count', () => {
  const [a, b] = [new LogStore(':memory:'), new LogStore(':memory:')];
  const add = (s, call) => { s.setSharedEntry('operators', call, { call }); s.setShared('operators', s.getSharedMap('operators')); };
  a.setShared('operators', { K0OLD: { call: 'K0OLD' } }); // from an older version
  const swap = () => { for (const [x, y] of [[a, b], [b, a]]) for (const [k, rec] of Object.entries(x.sharedSnapshot())) y.applyShared(k, rec); };
  swap();
  add(a, 'K1A'); add(b, 'K2B');
  swap();
  assert.deepEqual(Object.keys(a.getSharedMap('operators')).sort(), ['K0OLD', 'K1A', 'K2B']);
  b.setSharedEntry('operators', 'K0OLD', null); add(a, 'K3C');
  swap();
  for (const s of [a, b]) { assert.deepEqual(Object.keys(s.getSharedMap('operators')).sort(), ['K1A', 'K2B', 'K3C']); s.close(); }
});

test('an address that never answers is forgotten, unless it is a manual peer', async () => {
  const cfg = { eventKey: 'k', manualPeers: ['127.0.0.1:9'] };
  const node = new SyncNode({ store: new LogStore(':memory:'), getConfig: () => cfg, stationInfo: () => ({}), port: 0, discovery: false, pullEveryMs: 50, forgetMs: 300 });
  await node.start();
  try {
    node._ensurePeer('127.0.0.1', 10);
    await wait(100);
    assert.equal(node.peers.size, 2);
    assert.ok(await until(() => node.peers.size === 1));
    assert.ok(node.peers.has('127.0.0.1:9'));
    cfg.manualPeers = []; // taken out of Setup
    assert.ok(await until(() => node.peers.size === 0));
  } finally { await node.stop(); node.store.close(); }
});
