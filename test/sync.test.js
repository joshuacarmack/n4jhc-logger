'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { LogStore } = require('../src/core/log-store');
const { SyncNode, parseHostPort } = require('../src/net/sync-node');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(50); }
  return false;
}

// Three stations on localhost, each told about the others by port (no UDP).
async function cluster(n = 3, key = 'fd-secret') {
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const store = new LogStore(':memory:');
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
