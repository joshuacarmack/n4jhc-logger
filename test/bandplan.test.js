'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bandForFreq, checkFrequency } = require('../src/core/bandplan');

test('finds the band for a frequency', () => {
  assert.equal(bandForFreq(14250), '20m');
  assert.equal(bandForFreq(146520), '2m');
  assert.equal(bandForFreq(10120), null); // 30m is not a Field Day band
});

test('flags phone in the CW/data segment and license limits', () => {
  assert.deepEqual(checkFrequency(14250, { band: '20m', modeGroup: 'PH', license: 'G' }).problems, []);
  const cwSeg = checkFrequency(14050, { band: '20m', modeGroup: 'PH', license: 'E' }).problems;
  assert.equal(cwSeg.length, 1);
  assert.match(cwSeg[0].text, /CW\/Data segment/);
  const general = checkFrequency(14200, { band: '20m', modeGroup: 'PH', license: 'G' }).problems;
  assert.match(general[0].text, /General privileges/);
  assert.deepEqual(checkFrequency(14200, { band: '20m', modeGroup: 'PH', license: 'E' }).problems, []);
});

test('Technicians: CW only on 40m, phone on 10m up to 28.5 MHz', () => {
  assert.deepEqual(checkFrequency(7040, { modeGroup: 'CW', license: 'T' }).problems, []);
  assert.equal(checkFrequency(7040, { modeGroup: 'DG', license: 'T' }).problems.length, 1);
  assert.deepEqual(checkFrequency(28400, { modeGroup: 'PH', license: 'T' }).problems, []);
  assert.equal(checkFrequency(28600, { modeGroup: 'PH', license: 'T' }).problems.length, 1);
});

test('wrong band and out-of-band', () => {
  assert.match(checkFrequency(7200, { band: '20m', modeGroup: 'PH' }).problems[0].text, /in 40m, not 20m/);
  assert.equal(checkFrequency(10120, {}).problems[0].level, 'error');
});
