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
