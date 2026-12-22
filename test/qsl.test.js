'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LABEL_SHEETS, pickContacts, planLabels, countPrint, buildLabels, buildContactReport, buildCardList } = require('../src/core/qsl');

const RACE = { contest: 'GENERAL', special: 'SE-RACE-1A', name: 'Race <Day>', call: 'W4T' };
const q = (call, ts, over = {}) => ({ call, ts: `${ts}:00.000Z`, ts_epoch: Date.parse(`${ts}:00.000Z`), band: '20m', mode: 'SSB', mode_group: 'PH', rst_sent: '59', rst_rcvd: '57', name: '', qth: '', state: '', notes: '', operator: 'N4JHC', role: 'main', class: '', section: '', ...over });
const log = [
  q('W5XYZ', '2027-03-04T23:58', { name: 'Bob', state: 'TX' }),
  q('K1ABC/P', '2027-03-05T00:02', { notes: 'SASE <sent>' }),
  q('W5XYZ', '2027-03-05T01:00', { band: '40m', mode: 'CW', rst_sent: '599' }),
  q('N0PE', '2027-03-05T02:00', { deleted: 1 }),
];

test('label sheets fill a Letter page evenly', () => {
  for (const s of LABEL_SHEETS) {
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${s.id}: ${a} is not ${b}`);
    near(2 * s.left + (s.across - 1) * s.pitchX + s.width, 8.5);
    near(2 * s.top + (s.down - 1) * s.pitchY + s.height, 11);
  }
});

test('contacts are picked by call and UTC date, and missing calls are named', () => {
  assert.equal(pickContacts(log).rows.length, 3);
  assert.deepEqual(pickContacts(log, { from: '2027-03-05' }).rows.map((r) => r.call), ['K1ABC/P', 'W5XYZ']);
  assert.deepEqual(pickContacts(log, { to: '2027-03-04' }).rows.map((r) => r.call), ['W5XYZ']);
  const some = pickContacts(log, { calls: 'k1abc, n0pe\nw9zz' });
  assert.deepEqual([some.rows.map((r) => r.call), some.notFound], [['K1ABC/P'], ['N0PE', 'W9ZZ']]);
});

test('one label per station, more when its contacts do not fit, starting at any label', () => {
  assert.deepEqual(countPrint(log, RACE, { sheet: '5160' }), { contacts: 3, stations: 2, labels: 2, sheets: 1, perSheet: 30, notFound: [] });
  assert.equal(planLabels(log.slice(0, 3), RACE, { sheet: '5160', start: 30 }).sheets, 2);
  const many = Array.from({ length: 7 }, (_, i) => q('W5XYZ', `2027-03-05T0${i}:00`));
  const plan = planLabels(many, RACE, { sheet: '5160' });
  assert.deepEqual(plan.labels.map((l) => [l.qsos.length, l.part, l.of]), [[3, 1, 3], [3, 2, 3], [1, 3, 3]]);
  assert.equal(planLabels(many, RACE, { sheet: '5163' }).labels.length, 1);
  assert.equal(countPrint([], RACE).sheets, 0);
});

test('labels carry what a card needs, at the right place on the sheet', () => {
  const html = buildLabels({ qsos: log, event: RACE, options: { sheet: '5160', start: 5, nudgeX: 0.05, closing: 'pse' } });
  // Label 5 is the middle one in the second row.
  assert.match(html, /left:2\.9875in;top:1\.5in">\n<div class="to"><span>To <b>K1ABC\/P<\/b>/);
  assert.match(html, /<td>04 Mar 2027<\/td><td>23:58<\/td><td>20m<\/td><td>SSB<\/td><td>59<\/td>/);
  assert.match(html, /<b>W4T<\/b> Race &lt;Day&gt;<\/span><span>Pse QSL, 73/);
  assert.ok(!html.includes('N0PE'));
  assert.ok(!buildLabels({ qsos: log, event: { contest: 'GENERAL', special: 'GENERAL', name: 'General log', call: 'W4TRC' } }).includes('General log'));
  assert.throws(() => buildLabels({ qsos: log, event: RACE, options: { calls: 'W9ZZ' } }), /nothing to print/);
});

test('contest contacts: no report column, and GOTA contacts get their own card', () => {
  const fd = { contest: 'ARRL-FD', year: 2027, call: 'W4TRC', gotaCall: 'K4GOT', class: '3A', section: 'TN' };
  const qsos = [q('W5XYZ', '2027-06-26T18:00', { rst_sent: '', class: '2A', section: 'STX' }), q('W5XYZ', '2027-06-26T19:00', { rst_sent: '', role: 'gota', class: '2A', section: 'STX' })];
  const html = buildLabels({ qsos, event: fd, options: {} });
  assert.ok(!html.includes('RST'));
  assert.match(html, /<b>W4TRC<\/b> ARRL Field Day/);
  assert.match(html, /<b>K4GOT<\/b>/);
  assert.match(buildCardList({ qsos, event: fd }), /<th>Worked<\/th>/);
  assert.match(buildContactReport({ qsos, event: fd }), /<th>Class<\/th><th>Section<\/th>/);
});

test('contact report lists every contact, the card list every station once', () => {
  const report = buildContactReport({ qsos: log, event: RACE });
  assert.match(report, /3 contacts with 2 stations, 04 Mar 2027 to 05 Mar 2027 \(UTC\)/);
  assert.equal(report.match(/<b>W5XYZ<\/b>/g).length, 2);
  assert.match(report, /SASE &lt;sent&gt;/);
  const cards = buildCardList({ qsos: log, event: RACE });
  assert.equal(cards.match(/<b>W5XYZ<\/b>/g).length, 1);
  assert.match(cards, /<td>Bob<\/td><td><\/td><td>TX<\/td><td>04 Mar 2027 23:58 20m SSB; 05 Mar 2027 01:00 40m CW<\/td>/);
});
