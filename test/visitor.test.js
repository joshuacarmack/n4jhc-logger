'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LogStore } = require('../src/core/log-store');
const { buildStats } = require('../src/core/stats');
const { buildVisitor } = require('../src/core/visitor');
const { sectionMapShapes, sectionMapSvg } = require('../src/core/section-map-svg');

const FD = { contest: 'ARRL-FD', year: 2027, call: 'W4TRC', class: '3A', section: 'TN', power: 'low' };
const self = { id: 'me', name: 'TV', operator: '', band: '20m', mode: 'SSB', role: 'main' };
const view = (store, event, peers = []) => buildVisitor({
  event, recent: store.recent(40), peers, stats: buildStats(store.allQsos(), event, {}, Date.now(), { self, peers }),
});

test('the visitor screen says it in plain words', () => {
  const store = new LogStore(':memory:');
  store.logQso({ call: 'K3AAA', class: '2A', section: 'EPA', band: '20m', mode: 'SSB' });
  store.logQso({ call: 'VE3BBB', class: '1D', section: 'GH', band: '40m', mode: 'CW' });
  store.logQso({ call: 'K3AAA', class: '2A', section: 'EPA', band: '20m', mode: 'SSB' }); // dupe
  store.logQso({ call: 'G4CCC', class: '1D', section: 'DX', band: '20m', mode: 'FT8' });
  const peers = [
    { id: 'a', name: 'CW tent', operator: 'N4JHC', band: '40m', mode: 'CW', role: 'main', lastSeen: Date.now(), online: true },
    { id: 'b', name: 'Off', operator: 'W4XYZ', band: '15m', mode: 'SSB', role: 'main', lastSeen: 1, online: false },
  ];
  const v = view(store, FD, peers);
  assert.equal(v.eventName, 'ARRL Field Day 2027');
  assert.deepEqual(v.tiles.map((t) => [t.label, t.value]), [['Contacts', 3], ['Score', 10], ['Last hour', 3]]);
  assert.equal(v.latest.length, 3, 'dupes are left out');
  const byCall = Object.fromEntries(v.latest.map((q) => [q.call, q]));
  assert.equal(byCall.K3AAA.place, 'Eastern Pennsylvania');
  assert.equal(byCall.VE3BBB.how, 'Morse');
  assert.equal(byCall.G4CCC.place, 'Outside the US and Canada');
  assert.deepEqual(v.worked, ['EPA', 'GH'], 'DX is not on the map');
  assert.deepEqual(v.onAir, [{ operator: 'N4JHC', band: '40m', how: 'Morse' }], 'only signed-in stations that are on');
  assert.equal(v.cutOff, false);
  assert.equal(view(store, FD, [peers[1]]).cutOff, true);
  store.close();
});

test('special events light whole states and keep names private', () => {
  const store = new LogStore(':memory:');
  const event = { contest: 'GENERAL', special: 'SE-RACE-1', name: 'Race Day', call: 'W4T', year: 2027 };
  store.setEventContext(() => ({ id: 'SE-RACE-1', general: true }));
  store.logQso({ call: 'K6AAA', band: '17m', mode: 'SSB', name: 'Pat', qth: 'Fresno', state: 'CA', notes: 'secret' });
  store.logQso({ call: 'F5BBB', band: '20m', mode: 'CW', state: 'France' });
  const v = view(store, event);
  assert.deepEqual(v.tiles.map((t) => t.label), ['Contacts', 'States and provinces', 'Last hour']);
  assert.equal(v.tiles[1].value, 1);
  assert.equal(v.worked.length, 9, 'all of California');
  assert.equal(v.latest.find((q) => q.call === 'K6AAA').place, 'California');
  assert.doesNotMatch(JSON.stringify(v), /Pat|Fresno|secret/);
  store.close();
});

test('Ontario is on the map as one shape with four sections', () => {
  const geo = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'assets', 'geo', 'sections.geojson'), 'utf8'));
  const map = sectionMapShapes(geo);
  assert.equal(map.main.filter((s) => s.sections.includes('GH')).length, 1);
  assert.equal(sectionMapSvg(geo, ['GH']).match(/<path class="w"/g).length, 1);
});
