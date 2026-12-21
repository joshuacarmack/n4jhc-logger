'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildRecap } = require('../src/core/recap');
const { sectionMapSvg } = require('../src/core/section-map-svg');
const { FIELD_DAY } = require('../src/core/rules');
const geo = require('node:fs').readFileSync(require('node:path').join(__dirname, '../assets/geo/sections.geojson'), 'utf8');

const event = { contest: 'ARRL-FD', call: 'W4TRC', class: '3A', section: 'TN', power: 'low', year: 2027, club: 'Kingsport "KARC" Club' };
const T0 = Date.UTC(2027, 5, 26, 18, 5); // 2:05 PM EDT Saturday
const MIN = 60000;
let id = 0;
const q = (min, extra = {}) => ({ id: `q${id++}`, call: `K${id}A`, band: '20m', mode: 'SSB', mode_group: 'PH', section: 'GA', class: '1D', ts_epoch: T0 + min * MIN, operator: 'N4JHC', role: 'main', ...extra });
const recap = (qsos, over = {}) => buildRecap({ qsos, event, timeZone: 'America/New_York', operators: [{ call: 'N4JHC', name: 'Joshua' }], ...over });

test('recap has the site front matter, totals, busiest hour and roll call', () => {
  const dup = q(0, { call: 'W1AW' });
  const qsos = [dup, q(300), q(310, { mode: 'CW', mode_group: 'CW', section: 'CT', operator: 'KO4DCD', band: '40m' }), q(1200, { section: 'DX' }),
    q(301, { call: 'W1AW' }), q(302, { deleted: 1 })];
  const r = recap(qsos, { claims: { media: true, messages: 3 } });
  const m = r.markdown;
  assert.equal(r.slug, '2027-field-day-recap');
  assert.match(m, /^---\ntitle: "2027 Field Day Recap"\ndate: "2027-06-26"\nauthor: "W4TRC"\nsummary: "Kingsport \\"KARC\\" Club made 4 contacts in 2 ARRL sections/);
  assert.match(m, /tags: \["event-recap", "field-day"\]\ndraft: true\n---\n/);
  assert.match(m, /_June 26, 2027 to June 27, 2027_/);
  assert.match(m, /\| Busiest hour \| 2 contacts, from 7:05 PM EDT on Saturday \|/); // the dupe and the deleted one don't count
  assert.match(m, /\| 40M \| 1 \| — \| 1 \|/);
  assert.match(m, /\| Message handling \| 30 \|/);
  assert.match(m, /\| \*\*Claimed score\*\* \| \*\*140\*\* \|/); // (3 + 2) x 2 + 130
  assert.match(m, /- N4JHC: 3 contacts\n- KO4DCD: 1 contact\n/);
  assert.doesNotMatch(m, /Joshua/);
  assert.deepEqual(r.sections, ['CT', 'GA']);
  assert.deepEqual(r.warnings, []);
});

test('Winter Field Day lists objectives', () => {
  const r = recap([q(0), q(5, { mode: 'CW', mode_group: 'CW' })], { event: { ...event, contest: 'WFD', class: '2O' }, claims: { 'away-from-home': true } });
  assert.equal(r.slug, '2027-winter-field-day-recap');
  assert.match(r.markdown, /\| Operate more than ½ mile from home \| 3 \|/);
  assert.match(r.markdown, /\*\*18\*\*/); // 3 points x (2 + 3 + 1)
  assert.doesNotMatch(r.markdown, /Bonus point/);
});

test('an event with no scoring rule or sections still gets a recap', (t) => {
  FIELD_DAY[1999] = { ...FIELD_DAY[2026], name: 'Special event', scoring: 'none' };
  t.after(() => { delete FIELD_DAY[1999]; });
  const r = recap([q(0, { section: '' }), q(1, { section: '', operator: '' })], { event: { call: 'N4I', year: 1999, name: 'Netherland *Inn*' }, claims: { media: true } });
  assert.equal(r.slug, '2027-netherland-inn-recap'); // the year comes from the log
  assert.match(r.markdown, /title: "2027 Netherland \*Inn\* Recap"/);
  assert.match(r.markdown, /## N4I at Netherland \\\*Inn\\\* 2027/);
  assert.match(r.markdown, /"special-event"/);
  assert.doesNotMatch(r.markdown, /score|points|Bonus|section|undefined/i);
  assert.equal(r.mapFile, null);
  assert.match(r.warnings[0], /1 contact has no operator/);
});

test('an empty log is refused', () => {
  assert.throws(() => recap([]), /no contacts/);
});

test('section map fills in only the sections worked', () => {
  const svg = sectionMapSvg(JSON.parse(geo), ['TN', 'AK', 'PR']);
  assert.equal(svg.match(/<path class="w"/g).length, 3);
  assert.equal(svg.match(/<path/g).length, JSON.parse(geo).features.length);
  assert.doesNotMatch(svg, /NaN/);
});
