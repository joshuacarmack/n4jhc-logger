'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openSerial } = require('../src/rig/serial-rig');

// Stands in for the serialport package, noting how the port is opened.
function withFakePort(t) {
  const calls = [];
  const id = require.resolve('serialport');
  const saved = require.cache[id];
  class SerialPort {
    constructor(options) { calls.push(['new', options]); }
    open(cb) { calls.push(['open']); cb(null); }
    set(lines, cb) { calls.push(['set', lines]); cb(null); }
  }
  require.cache[id] = { id, filename: id, loaded: true, exports: { SerialPort } };
  t.after(() => { if (saved) require.cache[id] = saved; else delete require.cache[id]; });
  return calls;
}

test("opening an Icom's port leaves DTR and RTS off, so it can't key the radio", async (t) => {
  const calls = withFakePort(t);
  await openSerial({ path: 'COM13', baudRate: 19200, linesOff: true });
  assert.deepEqual(calls, [
    ['new', { path: 'COM13', baudRate: 19200, hupcl: false, autoOpen: false }],
    ['open'],
    ['set', { dtr: false, rts: false }],
  ]);
});

test('other radios open with DTR off and RTS left as it was', async (t) => {
  const calls = withFakePort(t);
  await openSerial({ path: 'COM9', baudRate: 9600 });
  assert.equal(calls[0][1].hupcl, false);
  assert.ok(!calls.some(([what]) => what === 'set'));
});
