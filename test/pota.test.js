'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LogStore } = require('../src/core/log-store');
const { buildStats } = require('../src/core/stats');
const { toAdif, toPotaFiles } = require('../src/core/adif');
const { parseParks, potaStats } = require('../src/core/parks');
const { eventIdFor, isPublic } = require('../src/core/rules');
const { listContacts } = require('../src/core/contacts');
const { POTA_MACROS, fillMacro } = require('../src/rig/macros');
const { spokenText } = require('../src/rig/speech');
const { buildReadiness } = require('../src/core/readiness');
const { summarize } = require('../src/net/admin-server');

const PARK = { contest: 'GENERAL', type: 'pota', special: 'SE-POTA-US-2169-A1B2C3', name: 'POTA US-2169', call: 'W4TRC', class: '', section: 'TN', parks: ['US-2169'] };
const DAY1 = Date.parse('2027-04-10T23:30:00Z');
const at = (min) => DAY1 + min * 60000;

function store(ev = PARK, now = DAY1) {
  const s = new LogStore(':memory:', { now: () => now });
  s.setEventContext({ id: eventIdFor(ev), general: true, parks: ev.parks });
  return s;
}

test('park numbers: tidied, home country filled in, old prefixes moved on', () => {
  assert.deepEqual(parseParks('us2169'), ['US-2169']);
  assert.deepEqual(parseParks('K-2169, 4567  us 12345;US-2169'), ['US-2169', 'US-4567', 'US-12345']);
  assert.deepEqual(parseParks('0005', 'CA'), ['CA-0005']);
  assert.deepEqual(parseParks('ve-0005 gb 0012'), ['CA-0005', 'GB-0012']);
  assert.deepEqual(parseParks('  '), []);
  for (const bad of ['US-21', 'Smokies', 'US-123456', '216']) assert.throws(() => parseParks(bad), /should look like US-2169/);
});

test('their park is checked, kept, searched and editable', () => {
  const s = store();
  const q = s.logQso({ call: 'N0AW', band: '20m', mode: 'SSB', their_parks: '0008 k-1234' }, { operator: 'N4JHC' });
  assert.equal(q.their_parks, 'US-0008,US-1234');
  assert.throws(() => s.logQso({ call: 'N0AW', band: '20m', mode: 'SSB', their_parks: 'lake' }), (e) => e.field === 'their_parks');
  assert.equal(listContacts(s.allQsos(), { text: 'us-1234' }).matched, 1);
  assert.equal(s.updateQso(q.id, { name: 'Al' }).their_parks, 'US-0008,US-1234');
  assert.equal(s.updateQso(q.id, { their_parks: '' }).their_parks, '');
});

test('ten in a UTC day; a repeat counts only on a new band, mode, park or day', () => {
  const s = store();
  const log = (min, o) => s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', ts_epoch: at(min), ...o });
  log(0, {});
  const again = log(1, {});
  log(2, { mode: 'FM' }); log(3, { band: '40m' }); log(4, { their_parks: '0008' });
  log(40, {}); // 0010z the next day
  const p = potaStats(s.allQsos(), at(41));
  assert.deepEqual(p.days, [{ date: '2027-04-10', counted: 4, p2p: 1, repeats: 1 }, { date: '2027-04-11', counted: 1, p2p: 0, repeats: 0 }]);
  assert.deepEqual(p.repeats, [again.id]);
  assert.equal(p.today.counted, 1);
  assert.equal(p.p2p, 1);
  assert.equal(buildStats(s.allQsos(), PARK, {}, at(41)).pota.today.counted, 1);
  assert.equal(buildStats(s.allQsos(), { ...PARK, type: '' }).pota, null);
});

test('typing a call says what they were worked on today, not yesterday', () => {
  const s = store(PARK, at(40));
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', ts_epoch: at(0) });
  assert.deepEqual(s.checkCall('K1A', '20m', 'PH').today, []);
  s.logQso({ call: 'K1A', band: '40m', mode: 'CW', their_parks: '0008' });
  assert.deepEqual(s.checkCall('K1A', '20m', 'PH').today, [{ band: '40m', mode: 'CW', their_parks: 'US-0008' }]);
});

test('upload file: the documented fields, one line per their park, nothing private', () => {
  const s = store();
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', rst_sent: '59', name: 'Ann', qth: 'Hartford', notes: 'private' }, { operator: 'N4JHC' });
  s.logQso({ call: 'N0AW', band: '40m', mode: 'FT4', their_parks: '0008 1234' }, { operator: 'N4JHC' });
  const files = toPotaFiles(s.allQsos(), PARK);
  assert.deepEqual(files.map((f) => [f.name, f.lines]), [['W4TRC@US-2169-20270410.adi', 3]]);
  const lines = files[0].text.split('<EOH>\n')[1].trim().split('\n');
  const plain = lines.find((l) => l.includes('K1A'));
  for (const f of ['<QSO_DATE:8>20270410', '<TIME_ON:6>233000', '<BAND:3>20m', '<MODE:3>SSB', '<STATION_CALLSIGN:5>W4TRC', '<OPERATOR:5>N4JHC', '<MY_SIG:4>POTA', '<MY_SIG_INFO:7>US-2169', '<MY_STATE:2>TN']) assert.ok(plain.includes(f), f);
  assert.doesNotMatch(plain, /<SIG:|<SIG_INFO:/);
  assert.doesNotMatch(files[0].text, /Ann|Hartford|private/);
  const p2p = lines.filter((l) => l.includes('N0AW'));
  assert.deepEqual(p2p.map((l) => /<SIG:4>POTA <SIG_INFO:7>(\S+)/.exec(l)[1]), ['US-0008', 'US-1234']);
  assert.match(p2p[0], /<MODE:4>MFSK <SUBMODE:3>FT4/);
});

test('two parks at once: a file for each, every contact in both', () => {
  const ev = { ...PARK, call: 'W4TRC/P', section: '', parks: ['US-2169', 'US-4567'] };
  const s = store(ev);
  assert.deepEqual(toPotaFiles(s.allQsos(), ev), []);
  s.logQso({ call: 'K1A', band: '20m', mode: 'CW' });
  const files = toPotaFiles(s.allQsos(), ev);
  assert.deepEqual(files.map((f) => f.name), ['W4TRC-P@US-2169-20270410.adi', 'W4TRC-P@US-4567-20270410.adi']);
  assert.match(files[1].text, /<STATION_CALLSIGN:7>W4TRC\/P .*<MY_SIG_INFO:7>US-4567/);
  assert.doesNotMatch(files[1].text, /US-2169|MY_STATE/);
});

test('the plain ADIF export carries the parks too, one record per contact', () => {
  const s = store();
  s.logQso({ call: 'N0AW', band: '20m', mode: 'SSB', their_parks: '0008 1234' });
  const out = toAdif(s.allQsos(), PARK);
  assert.equal(out.match(/<EOR>/g).length, 1);
  assert.match(out, /<MY_SIG_INFO:7>US-2169 .*<SIG_INFO:7>US-0008 .*<POTA_REF:15>US-0008,US-1234/);
});

test('a park log stays off the public dashboard; a special event does not', () => {
  assert.equal(isPublic(PARK), false);
  assert.equal(isPublic({ ...PARK, type: '' }), true);
  const cell = (type) => {
    const st = { id: 'a', vector: {}, station: { name: 'A' }, event: { contest: 'GENERAL', id: PARK.special, name: 'x', call: 'W4T', type }, sync: { peers: [] }, upload: { configured: true, state: 'ok' } };
    return buildReadiness({ status: summarize(st, new Map()) }).stations[0].checks.dashboard.text;
  };
  assert.deepEqual([cell('pota'), cell('')], ['Not used', 'Connected']);
});

test('messages: CQ POTA, and the park number in CW and spoken', () => {
  const ctx = { myCall: 'W4TRC', mySection: 'TN', myPark: 'US-2169 US-4567' };
  assert.equal(POTA_MACROS.length, 8);
  assert.equal(fillMacro(POTA_MACROS[0].cw, ctx), 'CQ POTA DE W4TRC W4TRC K');
  assert.equal(fillMacro(POTA_MACROS[7].cw, ctx), 'US-2169 US-4567');
  assert.equal(spokenText('{MYPARK}.', { myPark: 'US-2169' }), 'Uniform Sierra, Two One Six Nine.');
});

test('changing only their parks shows in the edit history', () => {
  const s = new LogStore(':memory:');
  s.setEventContext({ id: 'SE-POTA', general: true, parks: ['US-2169'] });
  const q = s.logQso({ call: 'N0AW', band: '20m', mode: 'SSB', their_parks: '0008' }, { operator: 'N4JHC' });
  s.updateQso(q.id, { their_parks: '0009' }, { operator: 'N4JHC' });
  assert.deepEqual(s.history().map((e) => e.fields), [[{ field: 'their_parks', label: 'Their parks', from: 'US-0008', to: 'US-0009' }]]);
  s.close();
});
