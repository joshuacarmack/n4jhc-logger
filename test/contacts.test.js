'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { LogStore } = require('../src/core/log-store');
const { listContacts } = require('../src/core/contacts');

test('contact list: newest first, filters, dupes and limit', () => {
  const store = new LogStore(':memory:');
  const log = (call, band, mode, operator, name, min) => store.logQso({ call, class: '2A', section: 'TN', band, mode, ts_epoch: Date.UTC(2027, 5, 26, 18, min) }, { operator, name });
  log('K1AAA', '20m', 'SSB', 'N4JHC', 'Phone', 0);
  log('K1AAA', '20m', 'SSB', 'W4ABC', 'Phone', 1); // dupe
  log('W2BBB', '40m', 'CW', 'W4ABC', 'CW', 2);
  store.deleteQso(log('N0DEL', '40m', 'CW', 'W4ABC', 'CW', 3).id);
  const calls = (f) => listContacts(store.allQsos(), f).rows.map((q) => q.call);

  const all = listContacts(store.allQsos());
  assert.deepEqual(all.rows.map((q) => q.call), ['W2BBB', 'K1AAA', 'K1AAA']);
  assert.deepEqual(all.rows.map((q) => q.dupe), [false, true, false]);
  assert.deepEqual(all.choices, { bands: ['40m', '20m'], stations: ['CW', 'Phone'], operators: ['N4JHC', 'W4ABC'] });
  assert.deepEqual(calls({ text: 'bbb cw' }), ['W2BBB']);
  assert.deepEqual(calls({ band: '20m', operator: 'N4JHC' }), ['K1AAA']);
  assert.deepEqual(calls({ group: 'CW' }), ['W2BBB']);
  assert.deepEqual(calls({ station: 'Phone', dupesOnly: true }), ['K1AAA']);
  const one = listContacts(store.allQsos(), { limit: 1 });
  assert.deepEqual([one.total, one.matched, one.rows.length], [3, 3, 1]);
  store.close();
});
