'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLog, callKind, splitCall, nearlySame } = require('../src/core/log-check');
const { contestWindow } = require('../src/core/rules');

const FD = { contest: 'ARRL-FD', year: 2027, call: 'W4TRC', gotaCall: 'K4GTA' };
const WFD = { contest: 'WFD', year: 2027, call: 'W4TRC' };
const T0 = Date.parse('2027-06-26T18:05:00Z');
let n = 0;
const q = (call, cls = '2A', section = 'CT', over = {}) => {
  n += 1;
  return { id: `q${n}`, call, class: cls, section, band: '20m', mode: 'SSB', mode_group: 'PH', freq_khz: 14250, ts_epoch: T0 + n * 1000, deleted: false, ...over };
};
const open = (list, event = FD) => checkLog(list, event).open;
const kinds = (list, event) => open(list, event).map((f) => f.kind);

test('real callsigns pass and broken ones do not', () => {
  for (const c of ['K1A', 'W4TRC', 'N4JHC', 'KE4ABC', 'AA4X', 'AB4XY', 'NA1AA', 'KL7RA', 'WP4Q', 'KG4AB']) assert.equal(callKind(c), 'us', c);
  for (const c of ['VE3XYZ', 'VA7AB', 'VO1NA', 'VY1AAA', 'CF3ABC']) assert.equal(callKind(c), 'ca', c);
  for (const c of ['XE1ABC', '4A1X']) assert.equal(callKind(c), 'mx', c);
  for (const c of ['G4ABC', '2E0ABC', 'S52AB', 'DL1ABC', '9A1AB', '4X1AB', '3DA0XY', 'C6AGU', 'II2ABC', 'JA1XYZ', 'P43A', 'HB9ABC']) assert.equal(callKind(c), 'dx', c);
  for (const c of ['K4', 'W44TRC', 'KE4ABCD', 'NE4ABC', 'AB4XYZ', 'E4ABC', '4ABC', 'KABC4', 'KEABC', 'VE33AB', 'K1ABC5', 'WW1W1W']) assert.equal(callKind(c), null, c);
});

test('portable calls are judged by the callsign inside', () => {
  assert.deepEqual(splitCall('W4TRC/P'), { base: 'W4TRC', kind: 'us', portable: true });
  assert.equal(splitCall('VE3/K1ABC').base, 'K1ABC');
  assert.equal(splitCall('G4ABC/W4').base, 'G4ABC');
  assert.deepEqual(kinds([q('VE3/K1ABC', '1C', 'ONS'), q('G4ABC/W4', '1D', 'TN')]), []);
});

test('nearlySame is one slip apart', () => {
  for (const [a, b] of [['K1ABC', 'K1ABD'], ['K1ABC', 'K1AB'], ['K1ABC', 'K1BAC'], ['K1ABC', 'KK1ABC'], ['KE4ABC', 'E4ABC']]) assert.ok(nearlySame(a, b) && nearlySame(b, a), `${a} ${b}`);
  for (const [a, b] of [['K1ABC', 'K1ABC'], ['K1ABC', 'K1CBA'], ['K1ABC', 'K2ABD'], ['K1ABC', 'K1A']]) assert.ok(!nearlySame(a, b) && !nearlySame(b, a), `${a} ${b}`);
});

test('a clean log has nothing to look at', () => {
  const r = checkLog([q('K1ABC'), q('K1ABC', '2A', 'CT', { band: '40m', freq_khz: 7200 }), q('VE3XYZ', '1D', 'ONS'), q('G4ABC', '1D', 'DX'), q('KG4AB', '1D', 'DX'), q('KH6XX', '3A', 'PAC', { freq_khz: null })], FD);
  assert.deepEqual(r.open, []);
  assert.equal(r.contacts, 6);
});

test('one station with two sections or classes', () => {
  const list = [q('K1ABC'), q('K1ABC/P', '2A', 'CT'), q('K1ABC', '2A', 'EMA'), q('W5XYZ', '3A', 'NTX'), q('W5XYZ', '2A', 'NTX')];
  const [s, c] = open(list);
  assert.equal(s.kind, 'section');
  assert.equal(s.title, 'K1ABC');
  assert.match(s.text, /2 different sections: CT twice, EMA once/);
  assert.equal(s.ids.length, 3);
  assert.equal(c.kind, 'class');
  assert.match(c.text, /3A once, 2A once/);
});

test('almost the same call only counts with the same exchange', () => {
  const [f, ...rest] = open([q('K1ABC'), q('K1ABD'), q('K1ABE', '3A', 'CT'), q('K1ABF', '2A', 'RI')]);
  assert.equal(f.kind, 'similar');
  assert.equal(f.title, 'K1ABC and K1ABD');
  assert.equal(rest.length, 0);
});

test('sections that do not fit the callsign', () => {
  assert.deepEqual(kinds([q('VE3XYZ', '1D', 'TN'), q('N5AA', '1D', 'ONS'), q('W9ZZ', '1E', 'DX'), q('G4ABC', '2D', 'VA')]), ['place', 'place', 'place', 'place']);
  const at = { ts_epoch: Date.parse('2027-01-23T17:00:00Z') };
  assert.deepEqual(kinds([q('XE1ABC', '1O', 'MX', at), q('XE2AA', '1O', 'DX', at)], WFD), []);
  assert.deepEqual(kinds([q('N5AA', '1O', 'MX', at)], WFD), ['place']);
});

test('odd calls, our own calls, huge classes and wrong frequencies', () => {
  assert.deepEqual(kinds([q('KE4ABCD', '2A', 'TN')]), ['call']);
  assert.deepEqual(kinds([q('W4TRC', '3A', 'TN'), q('K4GTA', '1D', 'GA')]), ['own', 'own']);
  assert.deepEqual(kinds([q('K1ABC', '22A')]), ['transmitters']);
  assert.deepEqual(kinds([q('K1ABC', '2A', 'CT', { band: '40m' })]), ['freq']);
});

test('contacts outside the event', () => {
  assert.deepEqual(contestWindow(FD), { start: Date.parse('2027-06-26T18:00:00Z'), end: Date.parse('2027-06-27T21:00:00Z') });
  assert.equal(contestWindow({ contest: 'ARRL-FD', year: 2026 }).start, Date.parse('2026-06-27T18:00:00Z'));
  assert.deepEqual(contestWindow(WFD), { start: Date.parse('2027-01-23T16:00:00Z'), end: Date.parse('2027-01-24T22:00:00Z') });
  const at = (iso) => ({ ts_epoch: Date.parse(iso) });
  const found = open([q('K1AAA', '2A', 'CT', at('2027-06-25T12:00:00Z')), q('K2BBB', '1D', 'WNY', at('2027-06-26T17:59:59Z')), q('K3CCC', '1D', 'EPA', at('2027-06-27T20:59:59Z')), q('K4DDD', '1D', 'GA', at('2027-06-27T21:00:00Z'))]);
  assert.deepEqual(found.map((f) => [f.kind, f.title]), [['time', '2 contacts'], ['time', '1 contact']]);
});

test('marked as right stays quiet until the log says something new', () => {
  const list = [q('K1ABC'), q('K1ABC', '2A', 'EMA')];
  const { key } = open(list)[0];
  const again = checkLog([...list, q('K1ABC', '2A', 'EMA', { band: '15m', freq_khz: 21300 })], FD, { [key]: { by: 'N4JHC' } });
  assert.equal(again.open.length, 0);
  assert.equal(again.accepted.length, 1);
  assert.equal(checkLog([...list, q('K1ABC', '2A', 'RI')], FD, { [key]: {} }).open.length, 1);
});

test('deleted contacts and general logs are left alone', () => {
  assert.deepEqual(open([q('K1ABC'), q('K1ABC', '2A', 'EMA', { deleted: true })]), []);
  assert.deepEqual(open([q('K4', '', '')], { contest: 'GENERAL', special: 'SE-X-1' }), []);
});
