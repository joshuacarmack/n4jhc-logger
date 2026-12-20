'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LogStore, ValidationError } = require('../src/core/log-store');

function store(start = Date.parse('2026-06-27T18:00:00Z')) {
  let t = start;
  const s = new LogStore(':memory:', { now: () => t });
  s.tick = (ms = 1000) => { t += ms; };
  return s;
}

const base = { call: 'K4ABC', class: '3A', section: 'TN', band: '20m', mode: 'SSB' };

test('logs a QSO and normalizes input', () => {
  const s = store();
  const q = s.logQso({ call: ' k4abc ', class: '3a', section: 'tennessee', band: '20m', mode: 'SSB' }, { operator: 'n4jhc' });
  assert.equal(q.call, 'K4ABC');
  assert.equal(q.class, '3A');
  assert.equal(q.section, 'TN');
  assert.equal(q.mode_group, 'PH');
  assert.equal(q.operator, 'N4JHC');
  assert.equal(q.ts, '2026-06-27T18:00:00.000Z');
});

test('rejects bad fields with the field name', () => {
  const s = store();
  assert.throws(() => s.logQso({ ...base, call: '123' }), (e) => e instanceof ValidationError && e.field === 'call');
  assert.throws(() => s.logQso({ ...base, class: '3G' }), (e) => e.field === 'class');
  assert.throws(() => s.logQso({ ...base, section: 'XYZ' }), (e) => e.field === 'section');
  assert.throws(() => s.logQso({ ...base, band: '17m' }), (e) => e.field === 'band');
});

test('dupe check is per band and mode group', () => {
  const s = store();
  s.logQso(base);
  assert.equal(s.checkCall('K4ABC', '20m', 'PH').dupe, true);
  assert.equal(s.checkCall('K4ABC', '20m', 'CW').dupe, false);
  assert.equal(s.checkCall('K4ABC', '40m', 'PH').dupe, false);
  // FM is in the same voice group as SSB.
  assert.equal(s.checkCall('k4abc', '20m', 'PH').dupe, true);
  // GOTA is its own callsign, so its own dupe space.
  assert.equal(s.checkCall('K4ABC', '20m', 'PH', 'gota').dupe, false);
  assert.deepEqual(s.checkCall('4AB', '20m', 'PH').partials, ['K4ABC']);
});

test('edit and delete', () => {
  const s = store();
  const q = s.logQso(base);
  s.tick();
  const e = s.updateQso(q.id, { section: 'KY' });
  assert.equal(e.section, 'KY');
  assert.equal(e.call, 'K4ABC');
  s.tick();
  assert.equal(s.deleteQso(q.id), true);
  assert.equal(s.allQsos().length, 0);
  assert.equal(s.checkCall('K4ABC', '20m', 'PH').dupe, false);
});

test('applying the same change twice is harmless and older versions lose', () => {
  const a = store();
  const b = store();
  const q = a.logQso(base);
  a.tick();
  a.updateQso(q.id, { section: 'KY' });
  const changes = a.changesSince({});
  // Deliver out of order, twice.
  for (const c of [...changes].reverse()) b.applyChange(c);
  for (const c of changes) b.applyChange(c);
  assert.equal(b.allQsos().length, 1);
  assert.equal(b.allQsos()[0].section, 'KY');
  assert.deepEqual(b.syncVector(), { [a.stationId]: 2 });
});

test('a delete that arrives before its QSO still wins', () => {
  const a = store();
  const b = store();
  const q = a.logQso(base);
  a.tick();
  a.deleteQso(q.id);
  const [up, del] = a.changesSince({});
  b.applyChange(del);
  b.applyChange(up);
  assert.equal(b.allQsos().length, 0);
});

test('call parking: park, list, recall, expire', () => {
  const s = store();
  assert.equal(s.park('w1a'), 1);
  assert.equal(s.park('K2B'), 2);
  assert.equal(s.park('W1A'), 1); // already parked: same slot
  assert.deepEqual(s.listParked().map((p) => p.call), ['W1A', 'K2B']);
  assert.equal(s.unpark(1), 'W1A');
  assert.deepEqual(s.listParked().map((p) => p.call), ['K2B']);
  s.tick(31 * 60 * 1000);
  assert.deepEqual(s.listParked(), []);
});

test('call parking replaces the oldest when all 9 are full', () => {
  const s = store();
  for (let i = 1; i <= 9; i++) { s.park(`K${i}AA`); s.tick(); }
  assert.equal(s.park('N4NEW'), 1);
  assert.equal(s.listParked().find((p) => p.slot === 1).call, 'N4NEW');
});

test('shared settings: the newest version wins on every station', () => {
  const a = store();
  const b = store(Date.parse('2026-06-27T18:00:00Z') + 5000);
  a.setShared('event', { call: 'W4TRC' });
  b.setShared('event', { call: 'W4XXX' }); // later
  assert.equal(a.applyShared('event', b.sharedSnapshot().event), true);
  assert.equal(b.applyShared('event', a.sharedSnapshot().event), false);
  assert.equal(a.getShared('event').call, 'W4XXX');
  assert.equal(LogStore.revOf('001797724550933.0004.abc'), 1797724550933004);
});
