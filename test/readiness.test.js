'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReadiness } = require('../src/core/readiness');
const { summarize } = require('../src/net/admin-server');
const { LogStore } = require('../src/core/log-store');
const { SyncNode } = require('../src/net/sync-node');

const NOW = Date.parse('2027-01-10T12:00:00Z');
const WFD = { contest: 'WFD', year: 2027, id: 'WFD2027', call: 'W4TRC', class: '3O', section: 'TN', name: '' };
const peer = (id, extra = {}) => ({ id, name: id.toUpperCase(), online: true, clockSkewMs: 5, lastSeen: NOW, vector: { a: 1 }, ...extra });

function status(id, peers, over = {}) {
  return {
    id, vector: { a: 1 }, station: { name: id.toUpperCase(), operator: 'N4JHC' }, event: WFD, keySet: true, passwordSet: true,
    app: { version: '0.1.10', latest: '0.1.10', updateReady: '' }, sync: { peers },
    rig: { enabled: true, connected: true, freqKhz: 14250.4, error: null }, upload: { configured: true, state: 'ok', lastError: null }, ...over,
  };
}
// Station a looks at itself and b (and whatever else is given).
function check(a = {}, b = {}, opts = {}) {
  const sum = summarize(status('a', [peer('b')], a), new Map([['b', status('b', [peer('a')], b)]]));
  return buildReadiness({ status: sum, now: NOW, ...opts });
}
const cell = (r, id, c) => r.stations.find((s) => s.id === id).checks[c];

test('two stations set up right are ready', () => {
  const r = check();
  assert.deepEqual(r.todo, []);
  assert.equal(r.state, 'ok');
  assert.equal(r.event, 'Winter Field Day 2027, W4TRC 3O TN');
  assert.ok(r.stations.every((s) => Object.values(s.checks).every((c) => c.state === 'ok')));
});

test('each setup mistake is caught on the station that has it', () => {
  const cases = [
    ['version', { app: { version: '0.1.9', latest: '' } }, 'bad', /Update to 0\.1\.10/],
    ['version', { app: { version: '0.1.9', latest: '', updateReady: '0.1.10' } }, 'bad', /Restart/],
    ['sync', { vector: {} }, 'warn', /catching up/],
    ['sync', { sync: { peers: [] } }, 'warn', /Can't reach A/],
    ['sync', { sync: { peers: [peer('a', { clockSkewMs: -90000 })] } }, 'warn', /90 s/],
    ['event', { event: { ...WFD, contest: 'ARRL-FD', id: 'FD2027' } }, 'bad', /ARRL Field Day 2027/],
    ['event', { event: { ...WFD, class: '1O' } }, 'bad', /1O/],
    ['password', { passwordSet: false }, 'bad', /password/],
    ['radio', { rig: { enabled: true, connected: false, error: 'COM3 not found' } }, 'bad', /COM3/],
    ['radio', { rig: { enabled: false } }, 'warn', /No radio/],
    ['dashboard', { upload: { configured: true, state: 'error', lastError: 'ENOTFOUND' } }, 'warn', /Another station can/],
    ['dashboard', { upload: { configured: false, state: 'off' } }, 'warn', /secret/],
  ];
  for (const [id, over, state, text] of cases) {
    const r = check({}, over);
    assert.equal(cell(r, 'b', id).state, state, `${id} ${text}`);
    assert.equal(r.state, state);
    assert.equal(cell(r, 'a', id).state, 'ok');
    assert.equal(r.todo.length, 1, `${id}: ${JSON.stringify(r.todo)}`);
    assert.deepEqual(r.todo[0].stations, ['B']);
    assert.match(r.todo[0].text, text);
  }
});

test('an older version that does not report the password is unknown, not fine', () => {
  const r = check({}, { passwordSet: undefined, app: { version: '0.1.9' } });
  assert.equal(cell(r, 'b', 'password').state, 'unknown');
  assert.equal(r.state, 'bad');
});

test('the same problem on several stations is one line', () => {
  const down = { upload: { configured: true, state: 'error', lastError: 'ENOTFOUND' } };
  const r = check(down, down);
  assert.deepEqual(r.todo.map((t) => [t.state, t.stations]), [['bad', ['A', 'B']]]);
});

test('error details are left out while settings are locked', () => {
  const r = check({}, { upload: { configured: true, state: 'error', lastError: 'ENOTFOUND' }, rig: { enabled: true, connected: false, error: 'COM3' } }, { full: false, silent: [{ address: '10.0.0.9', error: 'EHOSTUNREACH' }] });
  assert.doesNotMatch(JSON.stringify(r), /ENOTFOUND|COM3|10\.0\.0\.9|EHOSTUNREACH/);
});

test('a station heard before but off now is missing until it is removed', () => {
  const known = { c: { name: 'C', lastSeen: NOW - 86400000 } };
  const r = check({}, {}, { known });
  assert.equal(r.on, 2);
  assert.equal(cell(r, 'c', 'on').state, 'bad');
  assert.equal(r.state, 'bad');
  known.c.removedAt = NOW - 1000;
  assert.equal(check({}, {}, { known }).state, 'ok');
  known.c.lastSeen = NOW; // came back, then went off again
  assert.equal(check({}, {}, { known }).stations.length, 3);
});

test('the wrong contest is pointed out as the event gets close', () => {
  const fd = { event: { ...WFD, contest: 'ARRL-FD', id: 'FD2027', class: '3A' } };
  const at = (day) => check(fd, fd, { now: Date.parse(`${day}T12:00:00Z`) }).todo.map((t) => t.text);
  assert.match(at('2027-01-10')[0], /Winter Field Day 2027 is next \(January 23\), but the stations are set to ARRL Field Day 2027/);
  assert.match(at('2027-01-24')[0], /Winter/); // still on
  assert.deepEqual(at('2027-02-10'), []);
  assert.deepEqual(at('2027-06-27'), []);
  assert.match(at('2027-07-10')[0], /already over/);
  assert.match(check({}, {}, { now: Date.parse('2027-02-10T00:00:00Z') }).todo[0].text, /already over/);
});

test('one station alone, no event key, and never reached GitHub', () => {
  const alone = (over) => buildReadiness({ status: summarize(status('a', [], over), new Map()), now: NOW });
  assert.match(alone({}).todo[0].text, /No other stations/);
  assert.equal(alone({ keySet: false }).state, 'bad');
  assert.match(alone({ app: { version: '0.1.10', latest: '' } }).todo.map((t) => t.text).join(), /GitHub/);
});

test('loggers announcing a different event key are counted until they are fixed', () => {
  const store = new LogStore(':memory:');
  const cfg = { eventKey: 'ours' };
  const node = new SyncNode({ store, getConfig: () => cfg, stationInfo: () => ({}), discovery: false });
  const hear = (id, k) => node._onUdp(Buffer.from(JSON.stringify({ t: 'n4jhc', v: 1, k, id, port: 1 })), { address: '127.0.0.1' });
  const { keyId } = require('../src/net/sync-node');
  hear('x', keyId('other')); hear('x', keyId('other')); hear('y', keyId('third'));
  assert.equal(node.foreignCount(), 2);
  hear('x', keyId('ours'));
  assert.equal(node.foreignCount(), 1);
  store.close();
});
