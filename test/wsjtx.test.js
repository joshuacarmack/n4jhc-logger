'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const W = require('../src/rig/wsjtx');
const { logWsjtxQso } = require('../src/rig/wsjtx-log');
const { LogStore } = require('../src/core/log-store');
const { rulesFor } = require('../src/core/rules');

const T0 = Date.UTC(2027, 5, 26, 18, 30, 15);

test('parses a QSO Logged message', () => {
  const buf = W.encodeQsoLogged({ call: 'K4ABC', freqHz: 14075500, mode: 'FT8', timeOn: T0, timeOff: T0 + 60000, exchRcvd: '3A TN', operator: 'n4jhc' });
  const m = W.parseMessage(buf);
  assert.equal(m.kind, 'qso');
  assert.equal(m.call, 'K4ABC');
  assert.equal(m.timeOn, T0);
  assert.equal(m.timeOff, T0 + 60000);
  const q = W.qsoFromLogged(m);
  assert.deepEqual({ call: q.call, class: q.class, section: q.section, mode: q.mode, freqKhz: q.freqKhz, op: q.operator }, { call: 'K4ABC', class: '3A', section: 'TN', mode: 'FT8', freqKhz: 14075.5, op: 'N4JHC' });
});

test('parses a Logged ADIF message, FT4 as MFSK', () => {
  const adif = '<adif_ver:5>3.1.0 <programid:6>WSJT-X <EOH> <call:5>W1XYZ <gridsquare:4>FN31 <mode:4>MFSK <submode:3>FT4 <qso_date:8>20270626 <time_on:6>183015 <freq:9>7.048200 <band:3>40m <class:2>1D <arrl_sect:3>CT  <EOR>';
  const q = W.qsoFromAdif(W.parseMessage(W.encodeLoggedAdif({ adif })));
  assert.equal(q.call, 'W1XYZ');
  assert.equal(q.mode, 'FT4');
  assert.equal(q.class, '1D');
  assert.equal(q.section, 'CT');
  assert.equal(q.freqKhz, 7048.2);
  assert.equal(q.tsEpoch, T0);
});

test('ADIF exchange from SRX_STRING when class/section fields are missing', () => {
  const q = W.qsoFromAdif({ adif: '<call:4>N0AA<mode:3>FT8<srx_string:5>2B KS<freq:6>14.074<qso_date:8>20270626<time_on:4>1830<eor>' });
  assert.equal(q.class, '2B');
  assert.equal(q.section, 'KS');
});

test('parses Status with dial frequency and Field Day activity', () => {
  const m = W.parseMessage(W.encodeStatus({ dialHz: 7074000, mode: 'FT8', specialOp: W.FIELD_DAY_OP, deCall: 'W4TRC' }));
  assert.equal(m.kind, 'status');
  assert.equal(m.dialHz, 7074000);
  assert.equal(m.specialOp, 3);
  assert.equal(m.deCall, 'W4TRC');
});

test('ignores datagrams that are not WSJT-X', () => {
  assert.equal(W.parseMessage(Buffer.from('hello world, not wsjtx')), null);
});

function fdStore() {
  const store = new LogStore(':memory:');
  store.setEventContext({ id: 'FD2027', classLetters: 'ABCDEF' });
  return store;
}

const fd = rulesFor({ contest: 'ARRL-FD', year: 2027 });
const wfd = rulesFor({ contest: 'WFD', year: 2027 });

test('logs a WSJT-X contact as digital with the station operator', () => {
  const store = fdStore();
  const r = logWsjtxQso(store, { call: 'K4ABC', class: '3A', section: 'TN', mode: 'FT8', freqKhz: 14075.5, tsEpoch: T0, operator: 'N4JHC' },
    { station: { operator: 'KO4XYZ', name: 'Digital', role: 'main' }, bannedModes: fd.bannedModes || [] });
  assert.equal(r.logged, true);
  assert.equal(r.kind, 'good');
  const q = store.allQsos()[0];
  assert.equal(q.band, '20m');
  assert.equal(q.mode_group, 'DG');
  assert.equal(q.operator, 'KO4XYZ');
  assert.equal(q.station_name, 'Digital');
  assert.equal(q.event, 'FD2027');
  assert.equal(q.ts_epoch, T0);
});

test('a second message for the same contact is not logged twice', () => {
  const store = fdStore();
  const q = { call: 'K4ABC', class: '3A', section: 'TN', mode: 'FT8', freqKhz: 14075.5, tsEpoch: T0 };
  logWsjtxQso(store, q, {});
  const r = logWsjtxQso(store, { ...q, tsEpoch: T0 + 5000 }, {});
  assert.equal(r.logged, false);
  assert.equal(r.duplicate, true);
  assert.equal(store.allQsos().length, 1);
});

test('a real dupe (same band and mode group later) is logged and flagged', () => {
  const store = fdStore();
  store.logQso({ call: 'K4ABC', class: '3A', section: 'TN', band: '20m', mode: 'RTTY', ts_epoch: T0 - 3600000 });
  const r = logWsjtxQso(store, { call: 'K4ABC', class: '3A', section: 'TN', mode: 'FT8', freqKhz: 14074.9, tsEpoch: T0 }, {});
  assert.equal(r.logged, true);
  assert.equal(r.kind, 'warn');
  assert.match(r.text, /dupe/);
});

test('no Field Day exchange: not logged, tells the operator why', () => {
  const store = fdStore();
  const r = logWsjtxQso(store, { call: 'K4ABC', class: '', section: '', mode: 'FT8', freqKhz: 14075, tsEpoch: T0 }, {});
  assert.equal(r.logged, false);
  assert.match(r.text, /Field Day/);
  assert.equal(store.allQsos().length, 0);
});

test('unsupported mode and out-of-band frequency are refused', () => {
  const store = fdStore();
  assert.equal(logWsjtxQso(store, { call: 'K4ABC', class: '3A', section: 'TN', mode: 'JT65', freqKhz: 14076, tsEpoch: T0 }, {}).logged, false);
  assert.equal(logWsjtxQso(store, { call: 'K4ABC', class: '3A', section: 'TN', mode: 'FT8', freqKhz: 5357, tsEpoch: T0 }, {}).logged, false);
});

test('Winter Field Day: FT8 is logged with the not-allowed warning', () => {
  const store = new LogStore(':memory:');
  store.setEventContext({ id: 'WFD2027', classLetters: 'HIOM' });
  const r = logWsjtxQso(store, { call: 'K4ABC', class: '2O', section: 'TN', mode: 'FT8', freqKhz: 7075, tsEpoch: T0 }, { bannedModes: wfd.bannedModes, contestName: wfd.name });
  assert.equal(r.logged, true);
  assert.equal(r.kind, 'warn');
  assert.match(r.text, /not allowed in Winter Field Day/);
});

function send(port, buf) {
  return new Promise((resolve) => { const s = dgram.createSocket('udp4'); s.send(buf, port, '127.0.0.1', () => { s.close(); resolve(); }); });
}

test('listener over real UDP: QSO Logged plus Logged ADIF gives one contact', async () => {
  const port = 42000 + Math.floor(Math.random() * 2000);
  const l = new W.WsjtxListener({ port });
  const got = [];
  l.on('qso', (q) => got.push(q));
  assert.equal(await l.start(), true);
  await send(port, W.encodeHeartbeat({ version: '2.7.0' }));
  await send(port, W.encodeStatus({ dialHz: 14074000, mode: 'FT8' }));
  await send(port, W.encodeQsoLogged({ call: 'K4ABC', freqHz: 14075500, mode: 'FT8', timeOn: T0, exchRcvd: '3A TN' }));
  await send(port, W.encodeLoggedAdif({ adif: '<call:5>K4ABC<mode:3>FT8<freq:9>14.075500<qso_date:8>20270626<time_on:6>183015<class:2>3A<arrl_sect:2>TN<eor>' }));
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(got.length, 1);
  assert.equal(l.state.version, '2.7.0');
  assert.equal(l.state.status.dialKhz, 14074);
  l.stop();
});

test('listener: ADIF alone (JTDX-style) still logs', async () => {
  const port = 44000 + Math.floor(Math.random() * 2000);
  const l = new W.WsjtxListener({ port });
  const got = [];
  l.on('qso', (q) => got.push(q));
  await l.start();
  await send(port, W.encodeLoggedAdif({ id: 'JTDX', adif: '<call:5>W1XYZ<mode:3>FT8<freq:8>7.075000<qso_date:8>20270626<time_on:6>183015<srx_string:5>1D CT<eor>' }));
  await new Promise((r) => setTimeout(r, 1800));
  assert.equal(got.length, 1);
  assert.equal(got[0].section, 'CT');
  l.stop();
});

test('listener reports a port already in use', async () => {
  const port = 46000 + Math.floor(Math.random() * 2000);
  const blocker = dgram.createSocket('udp4');
  await new Promise((r) => blocker.bind(port, r));
  const l = new W.WsjtxListener({ port });
  try {
    const ok = await l.start();
    // Some systems let a reuseAddr socket share the port; either way it must not throw.
    // (Windows refuses with EACCES rather than EADDRINUSE.)
    if (!ok) assert.match(l.state.error, /in use/);
  } finally {
    l.stop();
    blocker.close();
  }
});
