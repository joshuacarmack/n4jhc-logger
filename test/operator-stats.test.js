'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { operatorStats, onAir, bestHour } = require('../src/core/operator-stats');
const { buildStats } = require('../src/core/stats');

const MIN = 60 * 1000;
const NOW = 1000 * MIN;
let n = 0;
function q(operator, band, mode_group, minsAgo, extra = {}) {
  n += 1;
  return { id: `q${n}`, call: `K${n}A`, operator, band, mode_group, section: 'TN', class: '1A', role: 'main', station_id: 'A', station_name: 'CW tent', ts_epoch: NOW - minsAgo * MIN, deleted: false, ...extra };
}

test('best hour is the most QSOs in any 60 minutes', () => {
  assert.deepEqual(bestHour([]), { count: 0, from: null });
  const ts = [0, 10, 59, 61, 62, 63].map((m) => m * MIN);
  assert.equal(bestHour(ts).count, 5); // 10, 59, 61, 62, 63
  assert.equal(bestHour(ts).from, 10 * MIN);
});

test('QSOs, points, bands and modes per operator', () => {
  const log = [
    q('N4JHC', '20m', 'CW', 5), q('N4JHC', '20m', 'CW', 20), q('N4JHC', '40m', 'PH', 90),
    q('KE4ABC', '40m', 'PH', 3), q('KE4ABC', '15m', 'DG', 30, { role: 'gota' }),
    q('', '20m', 'PH', 200),
  ];
  const s = operatorStats(log, { event: { contest: 'ARRL-FD' }, roster: [{ call: 'N4JHC', name: 'Joshua' }, { call: 'W4XYZ', name: 'Pat' }], now: NOW });
  assert.deepEqual(s.operators.map((o) => o.call), ['N4JHC', 'KE4ABC', '', 'W4XYZ']);
  const j = s.operators[0];
  assert.equal(j.name, 'Joshua');
  assert.equal(j.qsos, 3);
  assert.equal(j.points, 2 + 2 + 1);
  assert.deepEqual(j.modes, { PH: 1, CW: 2, DG: 0 });
  assert.deepEqual(j.bands, { '20m': 2, '40m': 1 });
  assert.equal(j.cells['20m CW'], 2);
  assert.equal(j.last10, 1);
  assert.equal(j.last60, 2);
  assert.equal(j.perHour, 6);
  assert.equal(j.bestHour.count, 2);
  assert.equal(j.lastAt, NOW - 5 * MIN);
  assert.equal(j.lastStation, 'CW tent');
  assert.equal(s.operators[1].points, 1, 'GOTA QSO earns no points');
  assert.equal(s.operators[3].qsos, 0, 'roster operator with no QSOs still listed');
  assert.deepEqual(s.bandsUsed, ['40m', '20m', '15m'], 'band plan order');
  assert.equal(s.total, 6);
  assert.equal(Math.round(j.share * 100), 50);
});

test('who is on each station, with their current run', () => {
  const log = [
    q('N4JHC', '20m', 'CW', 5), q('N4JHC', '20m', 'CW', 15), q('KE4ABC', '20m', 'CW', 70),
    q('W4XYZ', '40m', 'PH', 2, { station_id: 'B', station_name: 'Phone tent' }),
  ];
  const air = onAir(log, {
    self: { id: 'A', name: 'CW tent', operator: 'N4JHC', band: '20m', mode: 'CW', role: 'main' },
    peers: [
      { id: 'B', name: 'Phone tent', operator: 'N4JHC', band: '40m', mode: 'SSB', online: true, lastSeen: NOW },
      { id: 'C', name: 'VHF', operator: '', band: '2m', mode: 'FM', online: false, lastSeen: NOW - 30 * MIN },
      { id: 'D', name: 'never heard', lastSeen: null },
    ],
    roster: [{ call: 'N4JHC', name: 'Joshua' }],
    now: NOW,
  });
  assert.deepEqual(air.stations.map((r) => r.name), ['CW tent', 'Phone tent', 'VHF']);
  const a = air.stations[0];
  assert.equal(a.self, true);
  assert.equal(a.operatorName, 'Joshua');
  assert.equal(a.run, 2);
  assert.equal(a.runSince, NOW - 15 * MIN);
  assert.equal(a.last60, 2);
  const b = air.stations[1];
  assert.equal(b.run, 0, 'last QSO there was by someone else');
  assert.equal(b.lastQsoAt, NOW - 2 * MIN);
  assert.equal(air.stations[2].online, false);
  assert.deepEqual(air.doubled, [{ call: 'N4JHC', stations: ['CW tent', 'Phone tent'] }]);
});

test('buildStats leaves dupes and deleted QSOs out of operator stats', () => {
  const log = [q('N4JHC', '20m', 'CW', 10, { call: 'W1AW' }), q('N4JHC', '20m', 'CW', 5, { call: 'W1AW' }), q('N4JHC', '40m', 'CW', 4, { deleted: true })];
  const s = buildStats(log, {}, {}, NOW, { roster: [], self: { id: 'A', name: 'CW tent', operator: 'N4JHC' } });
  assert.equal(s.operatorStats.operators[0].qsos, 1);
  assert.equal(s.onAir.stations[0].run, 1);
  assert.equal(buildStats(log, {}, {}, NOW).onAir, null);
});
