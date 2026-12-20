'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LogStore } = require('../src/core/log-store');
const { computeScore } = require('../src/core/scoring');
const { toCabrillo } = require('../src/core/cabrillo');
const { buildSummary } = require('../src/core/summary');
const { rulesFor, eventIdFor } = require('../src/core/rules');

const WFD = { contest: 'WFD', year: 2027, call: 'W4TRC', class: '2O', section: 'TN', power: 'low' };
const FD = { contest: 'ARRL-FD', year: 2027, call: 'W4TRC', class: '3A', section: 'TN', power: 'low' };
const ctx = (ev) => { const r = rulesFor(ev); return { id: eventIdFor(ev), classLetters: r.classLetters, classHelp: r.classHelp, extraSections: r.extraSections }; };

function store() {
  let t = 1_800_000_000_000;
  return new LogStore(':memory:', { now: () => (t += 1000) });
}

test('each contest keeps its own log; old QSOs count as ARRL Field Day', () => {
  const s = store();
  s.logQso({ call: 'K1OLD', class: '1A', section: 'CT', band: '20m', mode: 'SSB' }); // before events existed
  s.setEventContext(ctx(WFD));
  assert.throws(() => s.logQso({ call: 'K1A', class: '2A', section: 'CT', band: '20m', mode: 'SSB' }), /H, I, O or M/);
  s.logQso({ call: 'K1A', class: '2O', section: 'CT', band: '20m', mode: 'SSB' });
  s.logQso({ call: 'XE1A', class: '1H', section: 'MX', band: '20m', mode: 'CW' });
  assert.deepEqual(s.allQsos().map((q) => q.call), ['K1A', 'XE1A']);
  assert.equal(s.checkCall('K1OLD', '20m', 'PH').dupe, false);
  s.setEventContext(ctx(FD));
  assert.deepEqual(s.allQsos().map((q) => q.call), ['K1OLD']);
  assert.throws(() => s.logQso({ call: 'XE1B', class: '1A', section: 'MX', band: '20m', mode: 'CW' }), /section/i);
  assert.deepEqual(s.eventCounts(), { FD: 1, WFD2027: 2 });
});

test('WFD score: points x (objectives + 1), derived objectives, banned modes', () => {
  const bands = ['160m', '80m', '40m', '20m', '15m', '10m'];
  const qsos = [];
  let i = 0;
  for (const band of bands) for (let k = 0; k < 3; k++) qsos.push({ id: `q${i}`, call: `K${i++}X`, band, mode: 'SSB', mode_group: 'PH', ts_epoch: i });
  qsos.push({ id: 'cw', call: 'W1CW', band: '20m', mode: 'CW', mode_group: 'CW', ts_epoch: 100 });
  qsos.push({ id: 'ft8', call: 'W1FT', band: '20m', mode: 'FT8', mode_group: 'DG', ts_epoch: 101 });
  const sc = computeScore(qsos, WFD, { 'away-from-home': true, bulletin: true });
  assert.equal(sc.qsoPoints, 18 + 2); // FT8 scores nothing
  assert.equal(sc.bannedQsos, 1);
  // six bands (6) + multi-mode (2) + away (3) + bulletin (1) = 12
  assert.equal(sc.om, 12);
  assert.equal(sc.total, 20 * 13);
  assert.equal(computeScore(qsos, { ...WFD, power: 'qrp' }, {}).om, 6 + 2 + 4);
});

test('WFD Cabrillo and summary', () => {
  const qsos = [
    { id: 'a', call: 'K1A', band: '20m', mode: 'SSB', mode_group: 'PH', class: '2O', section: 'CT', ts: '2027-01-23T16:05:00.000Z', ts_epoch: 1, freq_khz: 14250 },
    { id: 'b', call: 'K1B', band: '40m', mode: 'FT8', mode_group: 'DG', class: '1H', section: 'MX', ts: '2027-01-23T16:06:00.000Z', ts_epoch: 2 },
  ];
  const cab = toCabrillo(qsos, WFD, {});
  assert.match(cab, /CONTEST: WFD/);
  assert.doesNotMatch(cab, /ARRL-SECTION|K1B/);
  assert.match(cab, /QSO: 14250 PH 2027-01-23 1605 W4TRC\s+2O  TN\s+K1A\s+2O  CT/);
  const sum = buildSummary({ qsos, event: WFD, claims: { winlink: true } });
  assert.match(sum.html, /Winter Field Day 2027 entry summary/);
  assert.match(sum.html, /Objective multipliers \(1\) \+ 1/);
  assert.deepEqual(sum.warnings, ['Winlink email sent and received over RF: claimed with no proof note.']);
});

test('100% alternative power also earns the station-equipment objective', () => {
  const q = [{ id: 'a', call: 'K1A', band: '20m', mode: 'SSB', mode_group: 'PH', ts_epoch: 1 }];
  const sc = computeScore(q, WFD, { 'alt-power-100': true });
  assert.equal(sc.om, 3);
  const sum = buildSummary({ qsos: q, event: WFD, claims: { 'alt-power-100': true }, notes: { 'alt-power-100': 'Generator-free, photos' } });
  assert.deepEqual(sum.warnings, []);
  assert.match(sum.html, /Comes with 100% alternative power/);
});
