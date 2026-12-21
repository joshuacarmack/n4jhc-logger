'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LogStore } = require('../src/core/log-store');
const { openDatabase } = require('../src/core/sqlite');
const { buildStats } = require('../src/core/stats');
const { toAdif } = require('../src/core/adif');
const { listContacts } = require('../src/core/contacts');
const { rulesFor, eventIdFor, isGeneral, isGeneralId, specialEventId } = require('../src/core/rules');
const { bandForFreq, checkFrequency } = require('../src/core/bandplan');
const { normalizeState } = require('../src/core/states');
const { Uploader } = require('../src/net/uploader');
const { logWsjtxQso } = require('../src/rig/wsjtx-log');

const RACE = { contest: 'GENERAL', special: 'SE-RACE-DAY-1A2B3C', name: 'Race Day', call: 'W4T', class: '', section: 'TN' };
const PICNIC = { ...RACE, special: 'SE-PICNIC-4D5E6F', name: 'Picnic' };
const FD = { contest: 'ARRL-FD', year: 2027, call: 'W4TRC', class: '3A', section: 'TN', power: 'low' };
const ctx = (ev) => { const r = rulesFor(ev); return { id: eventIdFor(ev), general: isGeneral(ev), classLetters: r.classLetters, classHelp: r.classHelp, extraSections: r.extraSections }; };

function store(ev, file = ':memory:') {
  let t = 1_800_000_000_000;
  const s = new LogStore(file, { now: () => (t += 1000) });
  if (ev) s.setEventContext(ctx(ev));
  return s;
}

test('event ids: readable, unique by tail, safe for the dashboard', () => {
  const id = specialEventId('W4TRC 75th Anniversary, Kingsport!', 'a1b2c3');
  assert.equal(id, 'SE-W4TRC-75TH-ANNIVERSA-A1B2C3');
  assert.match(id, /^[A-Z0-9_-]{1,32}$/);
  assert.equal(specialEventId('???', 'a1'), 'SE-A1');
  assert.ok(isGeneralId(id) && isGeneralId('GENERAL') && !isGeneralId('FD2027') && !isGeneralId(''));
  assert.equal(rulesFor(RACE).name, 'Race Day');
  assert.equal(eventIdFor({ contest: 'GENERAL' }), 'GENERAL');
});

test('only the call is needed; details are tidied and checked', () => {
  const s = store(RACE);
  const bare = s.logQso({ call: 'k1a', band: '17m', mode: 'SSB' });
  assert.deepEqual([bare.call, bare.class, bare.section, bare.name, bare.event], ['K1A', '', '', '', RACE.special]);
  const q = s.logQso({ call: 'W5XYZ', band: '20m', mode: 'CW', rst_sent: '599', rst_rcvd: '57n', name: '  Bob \n Smith ', qth: 'Austin', state: 'texas', notes: 'First SES' }, { role: 'gota' });
  assert.deepEqual([q.rst_rcvd, q.name, q.state, q.notes, q.role], ['57N', 'Bob Smith', 'TX', 'First SES', 'main']);
  assert.throws(() => s.logQso({ call: 'W5XYZ', band: '20m', mode: 'CW', rst_sent: 'loud' }), (e) => e.field === 'rst_sent');
  const ed = s.updateQso(q.id, { qth: 'Waco' });
  assert.deepEqual([ed.qth, ed.name, ed.rst_sent], ['Waco', 'Bob Smith', '599']);
  assert.equal(normalizeState(' france'), 'FRANCE');
});

test('each event has its own log, and contests still refuse the extra bands', () => {
  const s = store(RACE);
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB' });
  s.setEventContext(ctx(PICNIC));
  assert.equal(s.allQsos().length, 0);
  s.setEventContext(ctx(FD));
  assert.equal(s.allQsos().length, 0);
  assert.throws(() => s.logQso({ call: 'K1A', class: '1A', section: 'CT', band: '17m', mode: 'SSB' }), (e) => e.field === 'band');
  s.setEventContext(ctx(RACE));
  assert.equal(s.allQsos().length, 1);
});

test('no dupes and no score: a repeat contact counts and shows who they were', () => {
  const s = store(RACE);
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', name: 'Ann', state: 'CT' });
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', name: 'Ann', state: 'CT' });
  s.logQso({ call: 'F5ABC', band: '20m', mode: 'CW', state: 'France' });
  const chk = s.checkCall('K1A', '20m', 'PH');
  assert.equal(chk.dupe, false);
  assert.equal(chk.last.name, 'Ann');
  const st = buildStats(s.allQsos(), RACE);
  assert.deepEqual([st.score.qsos, st.score.total, st.score.dupes], [3, null, 0]);
  assert.deepEqual(st.states, { CT: 2, FRANCE: 1 });
  assert.deepEqual(st.sectionsWorked, []);
  assert.ok(s.recent().every((q) => !q.dupe));
  assert.equal(listContacts(s.allQsos(), { text: 'ann' }).matched, 2);
});

test('ADIF carries the contact details and no contest fields', () => {
  const s = store(RACE);
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', rst_sent: '59', rst_rcvd: '57', name: 'Ann', qth: 'Hartford', state: 'CT', notes: 'QSL via bureau' });
  s.logQso({ call: 'F5ABC', band: '30m', mode: 'CW', qth: 'Paris', state: 'France', freq_khz: 10115 });
  const [a, b] = toAdif(s.allQsos(), RACE).split('<EOH>')[1].trim().split('\n');
  for (const f of ['<STATION_CALLSIGN:3>W4T', '<RST_SENT:2>59', '<RST_RCVD:2>57', '<NAME:3>Ann', '<QTH:8>Hartford', '<STATE:2>CT', '<COMMENT:14>QSL via bureau', '<APP_N4JHC_EVENT:8>Race Day']) assert.ok(a.includes(f), f);
  assert.doesNotMatch(a, /CONTEST_ID|CLASS|ARRL_SECT|SRX_STRING/);
  assert.match(b, /<BAND:3>30m .*<QTH:13>Paris, FRANCE/);
  assert.doesNotMatch(b, /<STATE/);
});

test('60, 30, 17 and 12 m are for general logging only', () => {
  assert.equal(bandForFreq(18130), null);
  assert.equal(bandForFreq(18130, { general: true }), '17m');
  assert.deepEqual(checkFrequency(18130, { general: true, modeGroup: 'PH', license: 'G' }).problems, []);
  assert.match(checkFrequency(10120, { general: true, modeGroup: 'PH' }).problems[0].text, /not phone/);
  assert.deepEqual(checkFrequency(5357, { general: true, modeGroup: 'DG', license: 'G' }).problems, []);
  assert.match(checkFrequency(5340, { general: true }).problems[0].text, /between the US 60m channels/);
});

test('WSJT-X contacts need no contest exchange', () => {
  const s = store(RACE);
  const r = logWsjtxQso(s, { call: 'K1A', class: '', section: '', mode: 'FT8', freqKhz: 18100.5, tsEpoch: 1_800_000_000_000, rstSent: '-05', rstRcvd: '+02', grid: 'FN31' }, { general: true });
  assert.equal(r.logged, true, r.text);
  assert.deepEqual([r.qso.band, r.qso.rst_sent, r.qso.rst_rcvd, r.qso.grid], ['17m', '-05', '+02', 'FN31']);
  assert.match(toAdif(s.allQsos(), RACE), /<GRIDSQUARE:4>FN31/);
});

test('the public dashboard gets a special event without names or notes, and never the general log', async () => {
  const s = store(RACE);
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', name: 'Ann', qth: 'Hartford', state: 'CT', notes: 'private' });
  let event = RACE;
  const bodies = [];
  const u = new Uploader({ store: s, fetchImpl: async (_url, o) => { bodies.push(o.body); return { ok: true }; }, getConfig: () => ({ url: 'https://example.test', secret: 'x', event, station: {}, stats: buildStats(s.allQsos(), event) }) });
  await u.tick();
  assert.equal(bodies.length, 1);
  assert.doesNotMatch(bodies[0], /Ann|Hartford|private/);
  const evs = JSON.parse(bodies[0]).events;
  assert.deepEqual([evs[0].event.id, evs[0].event.contest, evs[0].event.contest_name, evs[0].event.power_mult], [RACE.special, 'GENERAL', 'Race Day', 1]);
  assert.deepEqual([evs[2].qso.section, evs[2].qso.points, evs[2].qso.is_dupe], ['CT', 0, 0]);
  event = { contest: 'GENERAL', special: 'GENERAL', name: 'General log', call: 'W4TRC' };
  s.setEventContext(ctx(event));
  s.logQso({ call: 'K1A', band: '20m', mode: 'SSB' });
  await u.tick();
  assert.equal(bodies.length, 1);
  assert.equal(u.status.state, 'off');
});

test('details synced while on an older version appear after updating', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'n4jhc-'));
  const file = path.join(dir, 'log.sqlite');
  try {
    const s = store(RACE, file);
    const q = s.logQso({ call: 'K1A', band: '20m', mode: 'SSB', name: 'Ann', state: 'CT', rst_sent: '59' });
    s.close();
    // What an older version's file looks like: the change is whole, the table lacks the columns.
    const db = openDatabase(file);
    for (const c of ['rst_sent', 'rst_rcvd', 'name', 'qth', 'state', 'grid', 'notes']) db.exec(`ALTER TABLE qsos DROP COLUMN ${c}`);
    db.close();
    const again = store(RACE, file);
    const back = again.getQso(q.id);
    assert.deepEqual([back.name, back.state, back.rst_sent], ['Ann', 'CT', '59']);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
