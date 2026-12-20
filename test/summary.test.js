'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { buildSummary, bonusChecklist } = require('../src/core/summary');

const event = { call: 'W4TRC', class: '3A', section: 'TN', power: 'low', year: 2026, club: 'Test club' };
const q = (call, band, mode_group, t, extra = {}) => ({ id: call + band + mode_group, call, band, mode_group, mode: mode_group === 'PH' ? 'SSB' : mode_group, section: 'TN', class: '1A', ts_epoch: t, operator: 'N4JHC', role: 'main', ...extra });

test('bonus checklist follows the class letter and flags missing proof', () => {
  const list = bonusChecklist({ ...event, class: '2D' }, { media: true, youth: 7 }, { youth: 'Ages on sign-in sheet' });
  const media = list.find((b) => b.id === 'media');
  assert.ok(media.claimed && media.needsProof);
  const youth = list.find((b) => b.id === 'youth');
  assert.equal(youth.points, 100); // 7 x 20 capped at 100
  assert.equal(youth.needsProof, false);
  assert.equal(list.find((b) => b.id === 'public-location').applies, false); // not for class D
});

test('summary totals, warnings and escaping', () => {
  const qsos = [q('K1A', '20m', 'PH', 1000), q('K1B', '20m', 'CW', 2000), q('K1C', '40m', 'DG', 3000), q('K1A', '20m', 'PH', 4000, { id: 'dupe' })];
  const s = buildSummary({ qsos, event, claims: { media: true, 'sm-message': true }, notes: { 'sm-message': 'Radiogram <sent> 18:00' }, operators: [{ call: 'N4JHC', name: 'Joshua' }], generatedAt: new Date(10000) });
  assert.equal(s.score.qsoPoints, 1 + 2 + 2);
  assert.equal(s.score.total, 5 * 2 + 200);
  assert.deepEqual(s.warnings, ['Media publicity: claimed with no proof note.']);
  assert.match(s.html, /Radiogram &lt;sent&gt; 18:00/);
  assert.match(s.html, /Dupes removed: 1/);
  assert.match(s.html, /<td>Joshua<\/td>/);
});
