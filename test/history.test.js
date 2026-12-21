'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LogStore } = require('../src/core/log-store');
const { listHistory } = require('../src/core/history');

const T0 = Date.parse('2027-06-26T18:00:00Z');
function store(start = T0) {
  let t = start;
  const s = new LogStore(':memory:', { now: () => t });
  s.tick = (ms = 1000) => { t += ms; };
  return s;
}
const swap = (from, to) => { for (const c of from.changesSince(to.syncVector())) to.applyChange(c); };
const base = { call: 'K4ABC', class: '3A', section: 'TN', band: '20m', mode: 'SSB' };
const cw = { name: 'CW tent', operator: 'n4jhc' };
const phone = { name: 'Phone tent', operator: 'KE4XYZ' };

test('edits and deletes made at another station show who, where and what changed', () => {
  const a = store();
  const b = store(T0 + 60000);
  const q = a.logQso(base, cw);
  a.logQso({ ...base, call: 'W1AW' }, cw); // never touched, so not listed
  swap(a, b);
  b.updateQso(q.id, { section: 'KY', call: 'K4ABD' }, phone);
  b.tick();
  b.deleteQso(q.id, phone);
  swap(b, a);

  const h = a.history();
  assert.deepEqual(h, b.history());
  assert.deepEqual(h.map((e) => e.kind), ['edit', 'delete']);
  assert.deepEqual(h[0].fields.map((f) => [f.field, f.from, f.to]), [['call', 'K4ABC', 'K4ABD'], ['section', 'TN', 'KY']]);
  for (const e of h) {
    assert.equal(e.by, 'KE4XYZ');
    assert.equal(e.station, 'Phone tent');
    assert.equal(e.logged_by, 'N4JHC');
    assert.equal(e.logged_station, 'CW tent');
    assert.equal(e.call, 'K4ABD');
  }
  assert.equal(h[0].at, T0 + 60000);
  // Who made the edit is not who worked the contact.
  assert.equal(a.getQso(q.id).operator, 'N4JHC');
});

test('saving an edit that changes nothing is not listed', () => {
  const s = store();
  const q = s.logQso(base, cw);
  s.tick();
  s.updateQso(q.id, { section: 'TN' }, phone);
  assert.deepEqual(s.history(), []);
});

test('changes from older versions keep the station name, operator unknown', () => {
  const s = store();
  const q = s.logQso(base, cw);
  s.tick();
  s._record('delete', q.id, { id: q.id });
  const [e] = s.history();
  assert.equal(e.known, false);
  assert.equal(e.by, '');
  assert.equal(e.station, 'CW tent');
});

test('out of order arrival and an edit that beats a delete', () => {
  const a = store();
  const b = store(T0 + 5000);
  const q = a.logQso(base, cw);
  swap(a, b);
  a.tick();
  a.deleteQso(q.id, cw);
  b.updateQso(q.id, { section: 'KY' }, phone); // b had not heard of the delete, and is later
  const c = store();
  const all = [...a.changesSince({}), ...b.changesSince(a.syncVector())];
  c.applyChange(all[1]); // the delete alone: nothing to show yet
  assert.deepEqual(c.history(), []);
  for (const x of all.reverse()) c.applyChange(x);
  assert.deepEqual(c.history().map((e) => e.kind), ['delete', 'restore']);
  assert.equal(c.allQsos().length, 1);
});

test('only the current event is listed, even for a delete that arrived first', () => {
  const s = store();
  s.setEventContext({ id: 'FD2027' });
  const q = s.logQso(base, cw);
  s.tick();
  s.deleteQso(q.id, cw);
  const [up, del] = s.changesSince({});
  const b = store();
  b.applyChange(del);
  b.applyChange(up);
  b.setEventContext({ id: 'FD2027' });
  assert.equal(b.history().length, 1);
  b.setEventContext({ id: 'WFD2027' });
  assert.equal(b.history().length, 0);
});

test('find and filter', () => {
  const s = store();
  const q1 = s.logQso(base, cw);
  const q2 = s.logQso({ ...base, call: 'W1AW' }, cw);
  s.tick();
  s.updateQso(q1.id, { call: 'K4ABD' }, phone);
  s.tick();
  s.deleteQso(q2.id, cw);
  const h = s.history();
  const calls = (f) => listHistory(h, f).rows.map((e) => e.call);
  assert.deepEqual(calls({}), ['W1AW', 'K4ABD']); // newest first
  assert.deepEqual(calls({ text: 'k4abc' }), ['K4ABD']); // by the old call
  assert.deepEqual(calls({ kind: 'delete' }), ['W1AW']);
  assert.deepEqual(calls({ operator: 'KE4XYZ' }), ['K4ABD']);
  assert.deepEqual(calls({ station: 'CW tent' }), ['W1AW']);
  assert.equal(listHistory(h, { limit: 1 }).rows.length, 1);
  assert.deepEqual(listHistory(h).choices, { stations: ['CW tent', 'Phone tent'], operators: ['KE4XYZ', 'N4JHC'] });
});
