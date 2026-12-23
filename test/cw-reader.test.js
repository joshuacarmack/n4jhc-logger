'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('works out the frequency of a signal from its pitch', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'cw-reader.js'), 'utf8');
  const { signalKhz } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
  const rig = (make, mode) => ({ connected: true, freqKhz: 7030, make, mode });
  // Icom: CW is received on the lower sideband, so a higher pitch is lower in frequency.
  assert.equal(signalKhz(rig('icom', 'CW'), 1100, 600), 7029.5);
  assert.equal(signalKhz(rig('icom', 'CW-R'), 1100, 600), 7030.5);
  assert.equal(signalKhz(rig('kenwood', 'CW'), 1100, 600), 7030.5);
  assert.equal(signalKhz(rig('kenwood', 'CW-R'), 600, 600), 7030);
  assert.equal(signalKhz(rig('icom', 'USB'), 1100, 600), null);
  assert.equal(signalKhz({ connected: false }, 1100, 600), null);
});

test('works out the frequency of a station in a wide scan, either way round', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'cw-reader.js'), 'utf8');
  const { wideKhz } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
  assert.equal(wideKhz({ freqKhz: 7030 }, 13500, false), 7031.5);
  assert.equal(wideKhz({ freqKhz: 7030 }, 13500, true), 7028.5);
  assert.equal(wideKhz({ freqKhz: null }, 13500, true), null);
});
