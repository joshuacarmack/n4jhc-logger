'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { powerView } = require('../src/core/power');

test('says nothing on outside power, or when the computer can\'t tell', () => {
  assert.equal(powerView({ onBattery: false, pct: 5 }), null);
  assert.equal(powerView({ onBattery: null }), null);
});

test('warns as soon as power is lost, and more urgently as the battery drains', () => {
  const at = (pct) => powerView({ onBattery: true, pct }).stage;
  assert.deepEqual([100, 31, 30, 16, 15, 0].map(at), ['battery', 'battery', 'low', 'low', 'critical', 'critical']);
});

test('shows the charge and time left when they are known', () => {
  assert.equal(powerView({ onBattery: true, pct: 82, minutes: 128 }).title, 'Running on battery: 82% left, about 2 h 10 min.');
  assert.equal(powerView({ onBattery: true, pct: 28, minutes: 119 }).title, 'Battery low: 28% left, about 2 h.');
  assert.equal(powerView({ onBattery: true, pct: 9, minutes: 12.4 }).title, 'Battery almost empty: 9% left, about 12 min.');
  assert.equal(powerView({ onBattery: true, pct: 50, minutes: Infinity }).title, 'Running on battery: 50% left.');
  assert.equal(powerView({ onBattery: true }).title, 'Running on battery.');
});

test('OK hides the bar until the next stage', () => {
  const show = (pct, dismissed) => powerView({ onBattery: true, pct, dismissed }).show;
  assert.equal(show(80, null), true);
  assert.equal(show(60, 'battery'), false);
  assert.equal(show(30, 'battery'), true);
  assert.equal(show(31, 'low'), false);
  assert.equal(show(20, 'low'), false);
  assert.equal(show(15, 'low'), true);
  assert.equal(show(3, 'critical'), false);
});
