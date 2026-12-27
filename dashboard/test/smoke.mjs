// Smoke test against a running Worker (default: local `wrangler dev`).
//   npm run db:migrate:local && npx wrangler dev   (with INGEST_SECRET in .dev.vars)
//   WORKER_URL=http://localhost:8787 INGEST_SECRET=... npm test
import assert from 'node:assert/strict';

const URL_ = process.env.WORKER_URL || 'http://localhost:8787';
const SECRET = process.env.INGEST_SECRET || 'test-secret';
const EV = 'TEST' + Date.now().toString(36).toUpperCase();

async function ingest(events, secret = SECRET) {
  const r = await fetch(URL_ + '/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + secret },
    body: JSON.stringify({ events }),
  });
  return { status: r.status, body: await r.json() };
}
// With the secret, so the 10 second cache is skipped.
const fresh = async (path) => (await fetch(URL_ + path, { headers: { Authorization: 'Bearer ' + SECRET } })).json();
const stats = () => fresh(`/api/stats?event=${EV}`);
// ids are unique per run, so the test also passes on a database an earlier run has used
const qso = (id, rev, extra = {}) => ({ op: 'upsert', qso: {
  id: `${EV}-${id}`, rev, event: EV, call: 'W1AW', band: '20m', mode: 'CW', operator: 'N4JHC', section: 'CT',
  ts: '2027-06-27 18:00:00', ts_epoch: 1814205600, points: 2, station: 'cw-1', class: '3A', ...extra } });

assert.equal((await ingest([], 'wrong')).status, 401, 'bad secret rejected');

// event settings + heartbeat
let r = await ingest([{ op: 'event', event: { id: EV, call: 'W4TRC', power_mult: 2, bonus: 100 } },
                      { op: 'station', station: { id: 'cw-1', operator: 'N4JHC', band: '20m', mode: 'CW' } }]);
assert.equal(r.status, 200); assert.equal(r.body.event, EV);

// two stations upload the same QSO; then an edit (rev 2); then a stale copy (rev 1) arrives late
await ingest([qso('a', 1), qso('a', 1)]);
await ingest([qso('a', 2, { section: 'EMA' })]);
await ingest([qso('a', 1, { section: 'CT' })]);
let s = await stats();
assert.equal(s.total, 1, 'one QSO despite repeats');
assert.deepEqual(s.sectionsWorked, ['EMA'], 'newer edit kept, stale upsert ignored');
assert.equal(s.score, 2 * 2 + 100, 'points x power mult + bonus');
assert.equal(s.stations.length, 1);
assert.equal(s.byStation[0].station, 'cw-1');
assert.equal(s.eventInfo.call, 'W4TRC');

// dupes and junk sections don't count
await ingest([qso('b', 1, { call: 'K1ABC', is_dupe: 1 }), qso('c', 1, { call: 'K2ABC', section: 'XYZ' })]);
s = await stats();
assert.equal(s.total, 2, 'dupe excluded');
assert.deepEqual(s.sectionsWorked, ['EMA'], 'invalid section filtered');

// tombstone: delete at rev 3, then a lagging station re-sends rev 2 -> stays deleted
await ingest([{ op: 'delete', id: `${EV}-a`, rev: 3, event: EV }]);
await ingest([qso('a', 2, { section: 'EMA' })]);
s = await stats();
assert.equal(s.total, 1, 'deleted QSO not revived by stale upsert');
// same-rev upsert also loses to the delete; a newer rev (undelete/edit) wins
await ingest([qso('a', 3)]); assert.equal((await stats()).total, 1, 'delete wins a tie');
await ingest([qso('a', 4)]); assert.equal((await stats()).total, 2, 'newer rev restores');

// event scoping: another event's QSOs don't leak in
await ingest([{ ...qso('z', 1), qso: { ...qso('z', 1).qso, event: EV + 'X' } }]);
assert.equal((await stats()).total, 2, 'other event not counted');

// HTML page and sections endpoint
assert.match(await (await fetch(URL_ + '/')).text(), /W4TRC/);
assert.ok((await (await fetch(URL_ + '/api/sections')).json()).US.includes('TN'));

// self-hosted map and Leaflet
const geo = await (await fetch(URL_ + '/geo/sections.geojson')).json();
assert.ok(geo.features.some((f) => f.properties.code === 'EB'), 'section shapes served');
assert.equal((await fetch(URL_ + '/vendor/leaflet/leaflet.js')).status, 200, 'leaflet served');
assert.doesNotMatch(await (await fetch(URL_ + '/')).text(), /unpkg|cartocdn|raw\.githubusercontent/, 'no third-party assets');

// Winter Field Day event: objectives multiplier, MX counts as a section
const WEV = 'WFD' + EV;
await ingest([{ op: 'event', event: { id: WEV, contest: 'WFD', contest_name: 'Winter Field Day', power_mult: 4, bonus: 0, om: 3,
                                      objective_lines: [{ label: 'Outdoor', om: 1 }, { label: 'Non-home', om: 1 }, { label: 'Satellite QSO', om: 1 }] } },
              { op: 'upsert', qso: { ...qso('w1', 1).qso, event: WEV, section: 'MX' } }]);
const w = await fresh(`/api/stats?event=${WEV}`);
assert.equal(w.contest, 'WFD');
assert.equal(w.score, 2 * 4, 'WFD score = points x (om + 1)');
assert.equal(w.objectiveLines.length, 3);
assert.deepEqual(w.sectionsWorked, ['MX'], 'MX accepted');
assert.equal((await fetch(URL_ + '/geo/mexico.geojson')).status, 200, 'Mexico shape served');
// Special event: states instead of sections, no score
const SEV = 'SE-' + EV;
await ingest([{ op: 'event', event: { id: SEV, contest: 'GENERAL', contest_name: 'Race Day', call: 'W4T', power_mult: 1, bonus: 0 } },
              ...['TN', 'TN', 'France', ''].map((section, i) => ({ op: 'upsert', qso: { ...qso(`s${i}`, 1).qso, event: SEV, section, points: 0, class: '' } }))]);
const se = await fresh(`/api/stats?event=${SEV}`);
assert.equal(se.contest, 'GENERAL');
assert.equal(se.contestName, 'Race Day');
assert.equal(se.total, 4);
assert.equal(se.score, null, 'no score');
assert.deepEqual(se.sectionsWorked, []);
assert.deepEqual(se.states, [{ state: 'FRANCE', count: 1 }, { state: 'TN', count: 2 }]);
// The board shows the event picked last. A laptop left on another event, or an
// older logger that doesn't say when it was picked, can't take it over.
const pick = (id, chosen) => ingest([{ op: 'event', event: { id, call: 'W4TRC', power_mult: 1, bonus: 0, chosen } }]);
const board = async () => (await fresh('/api/stats')).event;
const t0 = Date.now() - 2;
await pick(WEV, t0); assert.equal(await board(), WEV);
await pick(EV, t0 - 1); assert.equal(await board(), WEV, 'picked earlier: no takeover');
await pick(EV); assert.equal(await board(), WEV, 'older logger: no takeover');
await pick(EV, t0 + 1); assert.equal(await board(), EV, 'picked later: the board follows');
// Viewers share one result for a few seconds.
const first = await fetch(`${URL_}/api/stats?event=${EV}`);
const before = await first.json();
await ingest([qso('cache', 1)]);
const second = await fetch(`${URL_}/api/stats?event=${EV}&x=1`);
const again = await second.json();
assert.equal(again.updated, before.updated, 'second viewer gets the shared result');
// Browsers must not keep either one, or the board freezes.
for (const res of [first, second]) assert.equal(res.headers.get('cache-control'), 'no-store');
assert.equal((await stats()).total, before.total + 1);

// put the current event back so later runs start clean
await ingest([{ op: 'event', event: { id: EV, call: 'W4TRC', power_mult: 2, bonus: 100 } }]);

console.log('smoke ok', EV);
