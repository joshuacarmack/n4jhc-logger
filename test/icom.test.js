'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { IcomRig } = require('../src/rig/icom');
const { FakeIc7300 } = require('./fake-ic7300');

async function connect(radioOpts) {
  const radio = new FakeIc7300(radioOpts);
  const rig = new IcomRig({ path: 'FAKE', pollMs: 50, openPort: async () => radio.port() });
  await rig.open();
  await new Promise((r) => setTimeout(r, 120));
  return { radio, rig };
}

test('reads frequency and mode from the radio', async () => {
  const { radio, rig } = await connect({ freqHz: 7030500, mode: 0x03 });
  assert.equal(rig.state.freqHz, 7030500);
  assert.equal(rig.state.mode, 'CW');
  radio.freqHz = 14250000; radio.mode = 0x01;
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(rig.state.freqHz, 14250000);
  assert.equal(rig.state.mode, 'USB');
  await rig.close();
});

test('keys CW text in 30-character pieces, sets speed, and stops', async () => {
  const { radio, rig } = await connect();
  await rig.setWpm(25);
  assert.deepEqual(radio.wpmLevel, [0x01, 0x15]);
  assert.equal(await rig.sendCw('CQ FD W4TRC W4TRC FD CQ FD W4TRC W4TRC FD'), true);
  assert.deepEqual(radio.sent, ['CQ FD W4TRC W4TRC FD CQ FD', 'W4TRC W4TRC FD']);
  assert.ok(rig.state.sendingUntil > Date.now());
  await rig.stopCw();
  assert.equal(radio.sent.at(-1), '<STOP>');
  assert.equal(rig.state.sendingUntil, 0);
  await rig.close();
});

test('the radio refuses CW text when not in CW mode', async () => {
  const { rig } = await connect({ mode: 0x01 });
  assert.equal(await rig.sendCw('TEST'), false);
  await rig.close();
});

test('plays voice memories T1-T8 and stops', async () => {
  const { radio, rig } = await connect({ mode: 0x01 });
  assert.equal(await rig.playVoice(1), true);
  await rig.playVoice(0);
  assert.deepEqual(radio.voice, [1, 0]);
  await rig.close();
});

test('turns break-in on before keying CW, and leaves it alone when asked', async () => {
  const { IcomRig } = require('../src/rig/icom');
  const { FakeIc7300 } = require('./fake-ic7300');
  for (const [setting, expect] of [['semi', 0x01], ['full', 0x02], ['leave', 0x00]]) {
    const radio = new FakeIc7300();
    const rig = new IcomRig({ path: 'FAKE', pollMs: 1000, openPort: async () => radio.port(), breakIn: setting });
    await rig.open();
    await rig.sendCw('TEST');
    assert.equal(radio.breakIn, expect, setting);
    await rig.close();
  }
  const radio = new FakeIc7300();
  radio.breakIn = 0x02; // operator already set full break-in
  const rig = new IcomRig({ path: 'FAKE', pollMs: 1000, openPort: async () => radio.port(), breakIn: 'semi' });
  await rig.open();
  await rig.sendCw('TEST');
  assert.equal(radio.breakIn, 0x02);
  await rig.close();
});

test('closing while transmitting unkeys the radio first, even mid-poll', async () => {
  const radio = new FakeIc7300();
  const rig = new IcomRig({ path: 'FAKE', pollMs: 1000, openPort: async () => radio.port() });
  await rig.open();
  assert.equal(await rig.ptt(true), true);
  rig.poll(); // a command is waiting for its answer when the close comes
  await rig.close();
  assert.deepEqual(radio.ptt, [true, false]);

  // Closed before the radio has answered the transmit command.
  const radio2 = new FakeIc7300();
  const rig2 = new IcomRig({ path: 'FAKE', pollMs: 1000, openPort: async () => radio2.port() });
  await rig2.open();
  await new Promise((r) => setTimeout(r, 50));
  rig2.ptt(true);
  await rig2.close();
  assert.equal(radio2.transmitting, false);
});

// Loses the first `n` transmit commands or answers that `match` picks.
function lossy(radio, { n = 1, commands = false, on }) {
  let left = n;
  const handle = radio._handle.bind(radio);
  const reply = radio._reply.bind(radio);
  let lose = false;
  radio._handle = (buf, p) => {
    const hit = left > 0 && buf[4] === 0x1c && buf.length === 8 && buf[6] === (on ? 1 : 0);
    if (hit) left -= 1;
    if (hit && commands) return;
    lose = hit;
    handle(buf, p);
    lose = false;
  };
  radio._reply = (...a) => { if (!lose) reply(...a); };
}

test('a lost command or answer never leaves the radio transmitting', async () => {
  for (const loss of [{ commands: true, on: false }, { on: false }, { on: true }]) {
    const radio = new FakeIc7300();
    lossy(radio, loss);
    const rig = new IcomRig({ path: 'FAKE', pollMs: 60000, timeoutMs: 40, openPort: async () => radio.port() });
    await rig.open();
    const on = await rig.ptt(true);
    assert.equal(on, !loss.on, 'no answer to transmit counts as refused');
    if (on) assert.equal(await rig.ptt(false), true);
    assert.equal(radio.transmitting, false);
    assert.equal(rig.transmitting, false);
    await rig.close();
  }
});

test('keeps trying to unkey a radio that stopped answering, and says so', async () => {
  const radio = new FakeIc7300();
  const rig = new IcomRig({ path: 'FAKE', pollMs: 60000, timeoutMs: 20, openPort: async () => radio.port() });
  await rig.open();
  await rig.ptt(true);
  lossy(radio, { n: 4, commands: true, on: false });
  assert.equal(await rig.ptt(false), false);
  assert.equal(rig.transmitting, true, 'still counts as transmitting, so Stop tries again');
  assert.match(rig.state.error, /may still be transmitting/);
  await rig.poll();
  assert.equal(radio.transmitting, false);
  assert.equal(rig.transmitting, false);
  assert.equal(rig.state.error, null);
  await rig.close();
});

test('a new message is not cut off by the end of the last one', async () => {
  const radio = new FakeIc7300();
  const rig = new IcomRig({ path: 'FAKE', pollMs: 60000, timeoutMs: 30, openPort: async () => radio.port() });
  await rig.open();
  await rig.ptt(true);
  lossy(radio, { on: false, commands: true });
  const off = rig.ptt(false);
  assert.equal(await rig.ptt(true), true);
  await off;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(radio.transmitting, true);
  await rig.close();
  assert.equal(radio.transmitting, false);
});

test('wide scan: switches the radio over, blocks sending, and puts everything back', async () => {
  const { radio, rig } = await connect({ freqHz: 7030000 });
  let saved = null;
  await rig.startScan('AM', (b) => { saved = b; });
  assert.deepEqual([radio.usbOutput, radio.mode, radio.filter], [1, 0x02, 1]);
  assert.deepEqual(saved, { mode: 0x03, filter: 2, output: 0, scanMode: 0x02 });
  assert.deepEqual(rig.state.scan, { kind: 'AM', ready: true });
  assert.equal(await rig.sendCw('TEST'), false);
  assert.equal(await rig.playVoice(1), false);
  assert.equal(await rig.ptt(true), false);
  assert.deepEqual([radio.sent, radio.voice, radio.ptt], [[], [], []]);
  await rig.endScan({ freqHz: 7031250 });
  assert.deepEqual([radio.usbOutput, radio.mode, radio.filter, radio.freqHz], [0, 0x03, 2, 7031250]);
  assert.deepEqual([rig.state.scan, rig.state.mode, rig.state.freqHz], [null, 'CW', 7031250]);
  assert.equal(await rig.sendCw('TEST'), true);
  await rig.close();
});

test('wide scan: closing the logger puts the radio back', async () => {
  const { radio, rig } = await connect();
  await rig.startScan('FM');
  assert.equal(radio.mode, 0x05);
  await rig.close();
  assert.deepEqual([radio.usbOutput, radio.mode, radio.filter], [0, 0x03, 2]);
});

test('wide scan: picking a mode on the radio ends it and keeps that mode', async () => {
  const { radio, rig } = await connect();
  await rig.startScan('AM');
  radio.mode = 0x01;
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual([radio.usbOutput, radio.mode, rig.state.scan], [0, 0x01, null]);
  await rig.close();
});

test('wide scan: a radio that refuses is left as it was, and one refusal is tried again', async () => {
  const { radio, rig } = await connect();
  radio.refuseFor = 1;
  await rig.startScan('AM');
  assert.equal(radio.usbOutput, 1);
  radio.refuseFor = 5;
  await assert.rejects(rig.endScan(), /normal USB sound/);
  assert.ok(rig.state.scan, 'still on, so Stop can be tried again');
  await rig.endScan();
  assert.equal(radio.usbOutput, 0);
  radio.refuseFor = 4;
  await assert.rejects(rig.startScan('AM'), /IF output/);
  assert.deepEqual([radio.usbOutput, radio.mode, rig.state.scan], [0, 0x03, null]);
  radio.mode = 0x01;
  await assert.rejects(rig.startScan('AM'), /CW first/);
  await rig.close();
});

test('wide scan: after a crash, puts back only what the scan left behind', async () => {
  const before = { mode: 0x03, filter: 2, output: 0, scanMode: 0x02 };
  const { radio, rig } = await connect({ mode: 0x02 });
  radio.usbOutput = 1;
  await rig.recoverScan(before);
  assert.deepEqual([radio.usbOutput, radio.mode], [0, 0x03]);
  radio.mode = 0x01;
  await rig.recoverScan(before); // someone has set it since
  assert.equal(radio.mode, 0x01);
  await rig.close();
});

test('a scan reports the manual notch, and notices when it is turned off', async () => {
  const radio = new FakeIc7300();
  radio.notch = 0x01;
  const rig = new IcomRig({ path: 'FAKE', pollMs: 60000, openPort: async () => radio.port() });
  await rig.open();
  await rig.startScan('AM');
  assert.equal(rig.state.scan.notch, true);
  radio.notch = 0x00;
  await rig.poll();
  assert.equal(rig.state.scan.notch, false);
  await rig.endScan();
  assert.equal(rig.state.scan, null);
  await rig.close();
});

test('a port with no Icom on it does not count as connected', async () => {
  const { radio, rig: ok } = await connect();
  assert.equal(ok.state.connected, true);
  await ok.close();
  let closed = 0;
  const openPort = async () => { const p = radio.port(); p.write = () => true; const { close } = p; p.close = (cb) => { closed++; close(cb); }; return p; };
  const rig = new IcomRig({ path: 'COM9', timeoutMs: 20, openPort });
  const seen = [];
  rig.on('state', (s) => seen.push(s.connected));
  await assert.rejects(rig.open(), /No Icom answered on COM9/);
  assert.ok(!seen.includes(true));
  assert.match(rig.state.error, /No Icom answered on COM9/);
  assert.equal(closed, 1, 'the port is free for the next try');
  await rig.close();
});
