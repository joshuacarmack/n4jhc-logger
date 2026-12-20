'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeScore, findDupes } = require('../src/core/scoring');
const { buildStats } = require('../src/core/stats');

let n = 0;
function q(call, band, mode_group, extra = {}) {
  n += 1;
  return { id: `q${String(n).padStart(3, '0')}`, call, band, mode_group, section: 'TN', class: '1A', role: 'main', ts_epoch: n * 1000, deleted: false, ...extra };
}

test('points by mode group and power multiplier', () => {
  const log = [q('K1A', '20m', 'PH'), q('K1A', '20m', 'CW'), q('K1A', '40m', 'DG'), q('K1A', '20m', 'PH')];
  const s = computeScore(log, { power: 'low' });
  assert.equal(s.qsos, 3);
  assert.equal(s.dupes, 1);
  assert.equal(s.qsoPoints, 1 + 2 + 2);
  assert.equal(s.multiplier, 2);
  assert.equal(s.total, 10);
  assert.equal(computeScore(log, { power: 'qrp-battery' }).total, 25);
  assert.equal(computeScore(log, { power: 'high' }).total, 5);
});

test('the later of two split-network dupes is flagged', () => {
  const a = q('W9X', '15m', 'PH', { ts_epoch: 5000, id: 'b' });
  const b = q('W9X', '15m', 'PH', { ts_epoch: 4000, id: 'a' });
  assert.deepEqual([...findDupes([a, b])], ['b']);
});

test('GOTA QSOs earn bonus only, in their own dupe space', () => {
  const log = [q('K1A', '20m', 'PH'), q('K1A', '20m', 'PH', { role: 'gota' }), q('K2B', '20m', 'CW', { role: 'gota' })];
  const s = computeScore(log, { power: 'low' });
  assert.equal(s.qsos, 1);
  assert.equal(s.gotaQsos, 2);
  assert.equal(s.gotaBonus, 10);
  assert.equal(s.total, 2 + 10);
});

test('bonuses respect caps and per-item counts', () => {
  const s = computeScore([], { power: 'low' }, { media: true, youth: 7, messages: 3, 'emergency-power': 25 });
  assert.equal(s.bonus, 100 + 100 + 30 + 2000);
});

test('stats: matrix, sections and rates', () => {
  const now = 100 * 60 * 1000;
  const log = [
    q('K1A', '20m', 'PH', { section: 'CT', ts_epoch: now - 5 * 60 * 1000 }),
    q('K2B', '40m', 'CW', { section: 'TN', ts_epoch: now - 30 * 60 * 1000 }),
    q('K3C', '40m', 'CW', { section: 'TN', ts_epoch: now - 90 * 60 * 1000 }),
  ];
  const st = buildStats(log, { power: 'low' }, {}, now);
  assert.equal(st.matrix['20m'].PH, 1);
  assert.equal(st.matrix['40m'].CW, 2);
  assert.deepEqual(st.sectionsWorked, ['CT', 'TN']);
  assert.equal(st.rate.last10, 1);
  assert.equal(st.rate.last60, 2);
});

test('rate meter: per station, per operator and 10-minute buckets', () => {
  const now = 200 * 60 * 1000;
  const log = [
    q('K1A', '20m', 'PH', { station_name: 'S1', operator: 'N4JHC', ts_epoch: now - 2 * 60 * 1000 }),
    q('K2B', '20m', 'PH', { station_name: 'S1', operator: 'W4XYZ', ts_epoch: now - 25 * 60 * 1000 }),
    q('K3C', '40m', 'CW', { station_name: 'S2', operator: 'N4JHC', ts_epoch: now - 70 * 60 * 1000 }),
  ];
  const r = buildStats(log, { power: 'low' }, {}, now).rate;
  assert.deepEqual(r.byStation.S1, { qsos: 2, last10: 1, last60: 2 });
  assert.deepEqual(r.byOperator.N4JHC, { qsos: 2, last10: 1, last60: 1 });
  assert.equal(r.buckets.at(-1), 1);
  assert.equal(r.buckets.at(-3), 1);
  assert.equal(r.buckets.at(-8), 1);
});
