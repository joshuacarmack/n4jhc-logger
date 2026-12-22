'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { KenwoodRig, kyChunks } = require('../src/rig/kenwood');
const { loggerMode } = require('../src/rig/civ');
const { FakeKenwood } = require('./fake-kenwood');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect(t, radioOpts, rigOpts) {
  const radio = new FakeKenwood(radioOpts);
  const rig = new KenwoodRig({ path: 'FAKE', pollMs: 40, probeMs: 30, timeoutMs: 60, voicePollMs: 20, openPort: async (o) => radio.port(o), ...rigOpts });
  t.after(() => rig.close());
  await rig.open();
  await sleep(30);
  return { radio, rig };
}

test('recognizes the model and reads frequency and mode', async (t) => {
  for (const [id, name] of [['019', 'TS-2000'], ['020', 'TS-480'], ['021', 'TS-590S'], ['022', 'TS-990S'], ['023', 'TS-590SG'], ['024', 'TS-890S'], ['099', 'Kenwood']]) {
    const { radio, rig } = await connect(t, { id, freqHz: 7030500 });
    assert.equal(rig.state.model, name);
    assert.equal(rig.state.freqHz, 7030500, name);
    assert.equal(rig.state.mode, 'CW', name);
    radio.vfo = '1'; radio.vfoB = 14250000; radio.mode = '2';
    await sleep(120);
    assert.equal(rig.state.freqHz, 14250000, name);
    assert.equal(rig.state.mode, 'USB', name);
  }
});

test('finds the radio\'s speed by itself, and says so when nothing answers', async (t) => {
  const { radio } = await connect(t, { baud: 9600 });
  assert.deepEqual(radio.opened, [115200, 9600]);
  const off = new FakeKenwood();
  off.on_ = false;
  const rig = new KenwoodRig({ path: 'COM9', probeMs: 10, openPort: async (o) => off.port(o) });
  await assert.rejects(rig.open(), /No Kenwood answered on COM9/);
  assert.equal(rig.state.connected, false);
  assert.match(rig.state.error, /No Kenwood answered/);
});

test('closing while it is still looking for the speed stops it', async () => {
  const off = new FakeKenwood();
  off.on_ = false;
  const rig = new KenwoodRig({ path: 'COM9', probeMs: 20, openPort: async (o) => off.port(o) });
  const opening = rig.open().catch(() => {});
  await sleep(10);
  await rig.close();
  await opening;
  assert.equal(off.opened.length, 1);
  assert.equal(rig.port, null);
});

test('a radio switched off shows as disconnected', async (t) => {
  const { radio, rig } = await connect(t);
  radio.on_ = false;
  await sleep(500);
  assert.equal(rig.state.connected, false);
  assert.match(rig.state.error, /not answering/);
});

test('splits CW into 24 characters, keeping the gap between words', () => {
  assert.deepEqual(kyChunks('cq fd w4trc w4trc fd cq fd w4trc'), ['CQ FD W4TRC W4TRC FD CQ', ' FD W4TRC']);
  assert.deepEqual(kyChunks('TU ^AR ; K'), ['TU _ K']);
  for (const c of kyChunks('A'.repeat(60))) assert.ok(c.length <= 24);
  assert.equal(kyChunks('A'.repeat(60)).join('').length, 60);
});

test('keys CW, sets speed and stops', async (t) => {
  const { radio, rig } = await connect(t);
  await rig.setWpm(25);
  assert.equal(radio.wpm, 25);
  assert.equal(await rig.sendCw('CQ FD W4TRC W4TRC FD CQ FD W4TRC'), true);
  await sleep(40);
  assert.deepEqual(radio.sent, ['CQ FD W4TRC W4TRC FD CQ', ' FD W4TRC']);
  assert.ok(rig.state.sendingUntil > Date.now());
  assert.equal(rig.state.sendQueue[0].text, 'CQ FD W4TRC W4TRC FD CQ FD W4TRC');
  await rig.stopCw();
  assert.equal(radio.sent.at(-1), '<STOP>');
  assert.equal(rig.state.sendingUntil, 0);
});

test('stops the keyer on the older radios too', async (t) => {
  for (const id of ['019', '020']) {
    const { radio, rig } = await connect(t, { id });
    await rig.stopCw();
    assert.deepEqual(radio.sent, ['<STOP>']);
  }
});

test('waits for room in the keyer, and stop drops what was waiting', async (t) => {
  const { radio, rig } = await connect(t);
  radio.full = true;
  const sending = rig.sendCw('TEST');
  await sleep(150);
  assert.deepEqual(radio.sent, []);
  radio.full = false;
  assert.equal(await sending, true);
  assert.deepEqual(radio.sent, ['TEST']);
  radio.full = true;
  const dropped = rig.sendCw('NEVER');
  await sleep(50);
  await rig.stopCw();
  radio.full = false;
  assert.equal(await dropped, true);
  await sleep(150);
  assert.deepEqual(radio.sent, ['TEST', '<STOP>']);
  assert.equal(rig.state.sendingUntil, 0);
});

test('in phone it refuses CW and leaves the VOX alone', async (t) => {
  const { radio, rig } = await connect(t, { mode: '2' });
  assert.equal(await rig.sendCw('TEST'), false);
  assert.deepEqual(radio.sent, []);
  assert.equal(radio.vox, '0');
});

test('turns break-in on before keying, and leaves it alone when asked', async (t) => {
  for (const [id, breakIn, delay, wantBk, wantDelay] of [
    ['023', 'semi', '0300', '1', '0300'], ['023', 'semi', '0000', '1', '0300'], ['023', 'full', '0300', '1', '0000'], ['023', 'leave', '0300', '0', '0300'],
    ['024', 'full', '0300', '1', '0000'], ['022', 'semi', '0300', '1', '0300'], ['022', 'full', '0300', '2', '0300'],
  ]) {
    const { radio, rig } = await connect(t, { id }, { breakIn });
    radio.delay = delay;
    await rig.sendCw('TEST');
    assert.equal(radio.breakIn, wantBk, `${id} ${breakIn}`);
    assert.equal(radio.delay, wantDelay, `${id} ${breakIn}`);
  }
  const { radio, rig } = await connect(t, {}, { breakIn: 'semi' });
  radio.breakIn = '1'; radio.delay = '0000'; // the operator already chose full break-in
  await rig.sendCw('TEST');
  assert.equal(radio.delay, '0000');
});

test('plays a voice memory, transmitting only while it lasts', async (t) => {
  const { radio, rig } = await connect(t, { mode: '2' });
  assert.equal(await rig.playVoice(2), true);
  assert.equal(radio.playing, 2);
  assert.equal(radio.transmitting, true);
  await sleep(250);
  assert.deepEqual(radio.ptt.slice(0, 2), ['TX', 'RX']);
  assert.equal(radio.transmitting, false);
  assert.equal(rig.transmitting, false);
  assert.equal(await rig.playVoice(5), false); // it has four
});

test('stopping a voice memory unkeys at once', async (t) => {
  const { radio, rig } = await connect(t, { mode: '2', voiceMs: 5000 });
  await rig.playVoice(1);
  await rig.stopAll();
  assert.equal(radio.playing, 0);
  assert.equal(radio.transmitting, false);
  assert.equal(rig.state.sendingUntil, 0);
});

test('without the voice unit it never transmits', async (t) => {
  const { radio, rig } = await connect(t, { id: '020', mode: '2', voiceUnit: false });
  assert.equal(await rig.playVoice(1), false);
  assert.deepEqual(radio.ptt, []);
});

test('TS-890S voice memories play from its message list', async (t) => {
  const { radio, rig } = await connect(t, { id: '024', mode: '2' });
  assert.equal(await rig.playVoice(6), true);
  assert.equal(radio.playing, 6);
  await rig.playVoice(0);
  assert.equal(radio.playing, 0);
});

test('synthesized voice uses the rear audio where the radio can', async (t) => {
  for (const [id, cmd] of [['023', 'TX1'], ['020', 'TX1'], ['019', 'TX']]) {
    const { radio, rig } = await connect(t, { id, mode: '2' });
    assert.equal(await rig.ptt(true), true);
    assert.equal(await rig.ptt(false), true);
    assert.deepEqual(radio.ptt, [cmd, 'RX']);
  }
});

test('closing while transmitting unkeys the radio first', async (t) => {
  const { radio, rig } = await connect(t, { mode: '2', voiceMs: 5000 });
  await rig.ptt(true);
  await rig.close();
  assert.equal(radio.transmitting, false);
  const b = await connect(t, { mode: '2', voiceMs: 5000 });
  await b.rig.playVoice(1);
  await b.rig.close();
  assert.equal(b.radio.transmitting, false);
});

test('Kenwood PSK follows as PSK31', () => {
  assert.equal(loggerMode('PSK', 'CW'), 'PSK31');
});
