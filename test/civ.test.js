'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const civ = require('../src/rig/civ');
const { fillMacro, DEFAULT_MACROS } = require('../src/rig/macros');

test('builds CI-V frames', () => {
  assert.deepEqual([...civ.frame(0x94, 0xe0, 0x03)], [0xfe, 0xfe, 0x94, 0xe0, 0x03, 0xfd]);
  assert.deepEqual([...civ.frame(0x94, 0xe0, 0x28, 0x00, [0x01])], [0xfe, 0xfe, 0x94, 0xe0, 0x28, 0x00, 0x01, 0xfd]);
});

test('frequency BCD round trip: 14.074 MHz', () => {
  const bytes = civ.encodeFreq(14074000);
  assert.deepEqual(bytes, [0x00, 0x40, 0x07, 0x14, 0x00]);
  assert.equal(civ.decodeFreq(bytes), 14074000);
});

test('parser splits frames, skips echoes noise and partial input', () => {
  const p = new civ.FrameParser();
  const freq = civ.frame(0xe0, 0x94, 0x03, null, civ.encodeFreq(7074000));
  const ok = Buffer.from([0xfe, 0xfe, 0xe0, 0x94, 0xfb, 0xfd]);
  const all = Buffer.concat([Buffer.from([0x00, 0xfe]), freq, ok]);
  const a = p.push(all.subarray(0, 7));
  const b = p.push(all.subarray(7));
  const frames = [...a, ...b];
  assert.equal(frames.length, 2);
  assert.equal(frames[0].cmd, 0x03);
  assert.equal(civ.decodeFreq(frames[0].data), 7074000);
  assert.equal(frames[1].cmd, civ.OK);
});

test('keyer speed levels', () => {
  assert.deepEqual(civ.wpmToLevel(6), [0x00, 0x00]);
  assert.deepEqual(civ.wpmToLevel(48), [0x02, 0x55]);
  assert.deepEqual(civ.wpmToLevel(25), [0x01, 0x15]); // 115
});

test('CW text is cleaned and cut into 30-character pieces on word breaks', () => {
  assert.deepEqual(civ.cwChunks('cq fd w4trc w4trc fd'), ['CQ FD W4TRC W4TRC FD']);
  const long = civ.cwChunks('CQ FIELD DAY CQ FIELD DAY DE W4TRC W4TRC W4TRC K');
  assert.ok(long.every((c) => c.length <= 30));
  assert.equal(long.join(' '), 'CQ FIELD DAY CQ FIELD DAY DE W4TRC W4TRC W4TRC K');
  assert.deepEqual(civ.cwChunks('5nn tu! #'), ['5NN TU']);
});

test('rig modes map to logger modes, keeping a picked digital mode', () => {
  assert.equal(civ.loggerMode('CW-R', 'SSB'), 'CW');
  assert.equal(civ.loggerMode('USB', 'CW'), 'SSB');
  assert.equal(civ.loggerMode('USB', 'FT8'), 'FT8');
  assert.equal(civ.loggerMode('FM', 'SSB'), 'FM');
  assert.equal(civ.loggerMode('USB', 'OLIVIA'), 'OLIVIA');
  assert.equal(civ.loggerMode('PSK', 'PSK63'), 'PSK63');
  assert.equal(civ.loggerMode('PSK', 'CW'), 'PSK31');
});

test('macros fill in our call, class, section and theirs', () => {
  const ctx = { myCall: 'W4TRC', myClass: '3A', mySection: 'TN', call: 'k1abc', operator: 'N4JHC' };
  assert.equal(fillMacro(DEFAULT_MACROS[0].cw, ctx), 'CQ FD W4TRC W4TRC FD');
  assert.equal(fillMacro(DEFAULT_MACROS[5].cw, ctx), 'K1ABC 3A TN');
  assert.equal(fillMacro('{CALL} TU', { ...ctx, call: '' }), 'TU');
});

test('cwTimeline follows real Morse timing', () => {
  const { cwTimeline, cwDurationMs } = require('../src/rig/civ');
  // PARIS is the standard 50-unit word (including the trailing word gap of 7).
  assert.equal(cwTimeline('PARIS').units, 43);
  const tl = cwTimeline('E T');
  assert.deepEqual(tl.ends, [1, 8, 11]); // E=1, then 3+4 gap, T=3
  assert.equal(cwDurationMs('PARIS', 20), 43 * 60);
});

test('queued CW starts when the previous message ends', async () => {
  const { IcomRig } = require('../src/rig/icom');
  const { FakeIc7300 } = require('./fake-ic7300');
  const radio = new FakeIc7300();
  const rig = new IcomRig({ path: 'FAKE', pollMs: 1000, openPort: async () => radio.port() });
  await rig.open();
  await rig.sendCw('CQ');
  await rig.sendCw('TEST');
  const [a, b] = rig.state.sendQueue;
  assert.equal(a.text, 'CQ');
  assert.equal(b.start, a.end);
  await rig.stopCw();
  assert.deepEqual(rig.state.sendQueue, []);
  await rig.close();
});
