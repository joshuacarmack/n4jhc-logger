'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LogStore } = require('../src/core/log-store');
const { toAdif } = require('../src/core/adif');
const { toCabrillo } = require('../src/core/cabrillo');

const event = { call: 'W4TRC', gotaCall: 'K4GTA', class: '4A', section: 'TN', power: 'low', year: 2026 };

function sample() {
  let t = Date.parse('2026-06-27T18:02:30Z');
  const s = new LogStore(':memory:', { now: () => (t += 60000) });
  s.logQso({ call: 'K1ABC', class: '2A', section: 'CT', band: '20m', mode: 'SSB', freq_khz: 14250 }, { operator: 'N4JHC' });
  s.logQso({ call: 'VE3XYZ', class: '1D', section: 'ONS', band: '6m', mode: 'FT4' }, { operator: 'N4JHC' });
  s.logQso({ call: 'K1ABC', class: '2A', section: 'CT', band: '20m', mode: 'FM' }, { operator: 'N4JHC' }); // dupe
  s.logQso({ call: 'W5Q', class: '1B', section: 'NTX', band: '40m', mode: 'CW' }, { operator: 'KN4NEW', role: 'gota' });
  return s.allQsos();
}

test('ADIF has a header and one record per QSO with correct lengths', () => {
  const adif = toAdif(sample(), event);
  assert.match(adif, /<EOH>/);
  assert.equal((adif.match(/<EOR>/g) || []).length, 4);
  assert.match(adif, /<CALL:5>K1ABC /);
  assert.match(adif, /<QSO_DATE:8>20260627 /);
  assert.match(adif, /<TIME_ON:6>180330 /);
  assert.match(adif, /<FREQ:5>14.25 /);
  assert.match(adif, /<MODE:4>MFSK <SUBMODE:3>FT4 /);
  assert.match(adif, /<ARRL_SECT:3>ONS /);
  assert.match(adif, /<STATION_CALLSIGN:5>K4GTA /);
});

test('other digital modes export with their ADIF names and count as digital', () => {
  const s = new LogStore(':memory:');
  const q = s.logQso({ call: 'K1ABC', class: '2A', section: 'CT', band: '40m', mode: 'JS8' });
  assert.equal(q.mode_group, 'DG');
  s.logQso({ call: 'K1ABD', class: '2A', section: 'CT', band: '40m', mode: 'CONTESTIA' });
  const adif = toAdif(s.allQsos(), event);
  assert.match(adif, /<MODE:4>MFSK <SUBMODE:3>JS8 /);
  assert.match(adif, /<MODE:8>CONTESTI /);
  assert.match(toCabrillo(s.allQsos(), event), /^QSO: +7000 +DG /m);
  s.close();
});

test('Cabrillo has the Field Day header and skips dupes', () => {
  const cab = toCabrillo(sample(), event, { media: true });
  const lines = cab.trimEnd().split('\r\n');
  assert.equal(lines[0], 'START-OF-LOG: 3.0');
  assert.ok(lines.includes('CONTEST: ARRL-FD'));
  assert.ok(lines.includes('CALLSIGN: W4TRC'));
  assert.ok(lines.includes('CATEGORY-POWER: LOW'));
  const qsoLines = lines.filter((l) => l.startsWith('QSO:'));
  assert.equal(qsoLines.length, 3);
  assert.equal(qsoLines[0], 'QSO: 14250 PH 2026-06-27 1803 W4TRC         4A  TN    K1ABC         2A  CT');
  assert.match(qsoLines[1], /^QSO: 50    DG .* VE3XYZ +1D  ONS$/);
  assert.match(qsoLines[2], /K4GTA/);
  // 1 PH QSO + 1 DG QSO = 3 points, x2 = 6, + 100 media + 5 GOTA
  assert.ok(lines.includes('CLAIMED-SCORE: 111'));
  assert.equal(lines.at(-1), 'END-OF-LOG:');
});
