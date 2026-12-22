'use strict';

const { isPota } = require('./parks');

// ARRL Field Day rules, one entry per year. Source: https://www.arrl.org/field-day-rules
// (2026 rules, revised 2026-03-01, unchanged from 2025). A new year is a new entry here.
const FIELD_DAY = {
  2026: {
    contest: 'ARRL-FD',
    name: 'ARRL Field Day',
    scoring: 'power', // QSO points x power multiplier + bonus points
    classLetters: 'ABCDEF',
    classHelp: 'a number and a letter A to F, like 3A',
    extraSections: [],
    bannedModes: [],
    contestId: 'ARRL-FD',
    adifContestId: 'ARRL-FD',
    pointsByModeGroup: { PH: 1, CW: 2, DG: 2 },
    // Power multiplier is set by the highest power any transmitter in the entry used.
    power: [
      { id: 'qrp-battery', label: '5 W or less, battery/solar/natural power', multiplier: 5, cabrillo: 'QRP' },
      { id: 'qrp-mains', label: '5 W or less, mains or generator', multiplier: 2, cabrillo: 'QRP' },
      { id: 'low', label: '100 W or less', multiplier: 2, cabrillo: 'LOW' },
      { id: 'high', label: 'Over 100 W', multiplier: 1, cabrillo: 'HIGH' },
    ],
    gotaBonusPerQso: 5,
    // Bonus points. max is the cap; per marks bonuses counted per item (youth, messages, transmitters).
    bonuses: [
      { id: 'emergency-power', label: '100% emergency power (per transmitter, up to 20)', points: 100, per: 'transmitter', max: 2000, classes: 'ABCEF' },
      { id: 'media', label: 'Media publicity', points: 100, classes: 'ABCDEF' },
      { id: 'public-location', label: 'Public location', points: 100, classes: 'ABF' },
      { id: 'info-table', label: 'Public information table', points: 100, classes: 'ABF' },
      { id: 'sm-message', label: 'Message to Section Manager', points: 100, classes: 'ABCDEF' },
      { id: 'messages', label: 'Message handling (10 each, up to 10)', points: 10, per: 'message', max: 100, classes: 'ABCDEF' },
      { id: 'satellite', label: 'Satellite QSO', points: 100, classes: 'ABF' },
      { id: 'natural-power', label: 'Alternate power (5+ QSOs)', points: 100, classes: 'ABEF' },
      { id: 'w1aw', label: 'W1AW Field Day bulletin copied', points: 100, classes: 'ABCDEF' },
      { id: 'education', label: 'Educational activity', points: 100, classes: 'ADEF' },
      { id: 'elected-official', label: 'Elected official visit', points: 100, classes: 'ABCDEF' },
      { id: 'agency', label: 'Served agency representative visit', points: 100, classes: 'ABCDEF' },
      { id: 'youth', label: 'Youth participants, 18 or under (20 each, up to 5)', points: 20, per: 'youth', max: 100, classes: 'ABCDEF' },
      { id: 'social-media', label: 'Social media promotion', points: 100, classes: 'ABCDEF' },
      { id: 'safety-officer', label: 'Safety Officer (checklist verified)', points: 100, classes: 'A' },
      { id: 'site-responsibilities', label: 'Site responsibilities checklist', points: 50, classes: 'BCDEF' },
      { id: 'gota-coach', label: 'GOTA coach (10+ supervised QSOs)', points: 100, classes: 'AF' },
      { id: 'web-submission', label: 'Entry submitted on the web app', points: 50, classes: 'ABCDEF' },
    ],
  },
};
FIELD_DAY[2027] = FIELD_DAY[2026]; // Assume no change until the 2027 rules are published.

// Winter Field Day (WFDA). Source: https://winterfieldday.org/downloads/2027-rules-v3.pdf
// (version 3, 04 Oct 2026), checked 2026-12-20. Score = QSO points x (OM + 1).
// Satellite objectives were dropped for 2027.
// derived objectives are worked out from the log; the rest are ticked by hand.
const WINTER_FIELD_DAY = {
  2027: {
    contest: 'WFD',
    name: 'Winter Field Day',
    scoring: 'objectives',
    classLetters: 'HIOM',
    classHelp: 'a number and H, I, O or M, like 2O',
    extraSections: ['MX'],
    // WSJT modes are excluded (the logger's mode list only has FT8 and FT4 of these).
    bannedModes: ['FT2', 'FST4', 'FT4', 'FT8', 'JT4', 'JT9', 'JT65', 'Q65', 'MSK144', 'WSPR', 'FST4W', 'ECHO'],
    contestId: 'WFD',
    adifContestId: 'WFD',
    pointsByModeGroup: { PH: 1, CW: 2, DG: 2 },
    power: [
      { id: 'qrp', label: 'QRP: 10 W phone, 5 W CW/digital, whole event', multiplier: 1, cabrillo: 'QRP' },
      { id: 'low', label: '100 W PEP or less', multiplier: 1, cabrillo: 'LOW' },
    ],
    gotaBonusPerQso: 0,
    bonuses: [],
    categories: { H: 'Home (inside a permanent residence)', I: 'Indoor (club shack, EOC, church)', O: 'Outdoor (tent, pavilion, canopy)', M: 'Mobile (RV, car, trailer, boat)' },
    objectives: [
      { id: 'six-bands', label: '3 QSOs on each of 6 or more bands', om: 6, derived: true },
      { id: 'twelve-bands', label: '3 QSOs on each of 12 or more bands', om: 6, derived: true },
      { id: 'multi-mode', label: 'Two or more mode groups (phone, CW, digital)', om: 2, derived: true },
      { id: 'qrp', label: 'QRP the whole event (set Power to QRP)', om: 4, derived: true },
      { id: 'sstv', label: 'Send and receive the WFD SSTV image in a logged QSO', om: 2 },
      { id: 'alt-power-equipment', label: 'Station equipment on alternative power', om: 1 },
      { id: 'alt-power-100', label: '100% alternative power (also earns the one above)', om: 2 },
      { id: 'away-from-home', label: 'Operate more than ½ mile from home', om: 3 },
      { id: 'new-antennas', label: 'Two or more new antennas, a QSO on each', om: 1 },
      { id: 'cross-band-repeater', label: 'Cross-band repeater, 3 contacts (no QSO credit)', om: 3 },
      { id: 'winlink', label: 'Winlink email sent and received over RF', om: 1 },
      { id: 'bulletin', label: 'Copy the WFD Bulletin (send the copy with the log)', om: 1 },
      { id: 'six-hours', label: 'Operate six continuous hours', om: 2 },
    ],
  },
};

// General logging and special event stations: no scoring, no dupes, no fixed
// exchange. Each special event is a separate log with its own name and callsign.
const GENERAL = {
  contest: 'GENERAL',
  name: 'General log',
  scoring: 'none',
  classLetters: '',
  classHelp: '',
  extraSections: [],
  bannedModes: [],
  contestId: '',
  adifContestId: '',
  pointsByModeGroup: { PH: 0, CW: 0, DG: 0 },
  power: [{ id: 'low', label: 'Not used', multiplier: 1, cabrillo: 'LOW' }],
  gotaBonusPerQso: 0,
  bonuses: [],
};
const GENERAL_ID = 'GENERAL'; // the everyday log that is always there

function isGeneral(ev) {
  return Boolean(ev) && ev.contest === 'GENERAL';
}

// The everyday log and park activations are nobody else's business; special events
// have a public board.
function isPublic(ev) {
  return eventIdFor(ev) !== GENERAL_ID && !isPota(ev);
}

// Is this QSO event id (qsos.event) a general or special event log?
function isGeneralId(id) {
  return id === GENERAL_ID || String(id || '').startsWith('SE-');
}

// An id for a new special event: readable, and unique through its random tail.
// The dashboard takes ids of up to 32 of A-Z, 0-9, _ and -.
function specialEventId(name, tail) {
  const slug = String(name || '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 20).replace(/^-+|-+$/g, '');
  return ['SE', slug, String(tail).toUpperCase()].filter(Boolean).join('-');
}

const DEFAULT_YEAR = 2026;
const CONTESTS = { 'ARRL-FD': FIELD_DAY, WFD: WINTER_FIELD_DAY };

// The events Setup offers, newest first within each contest.
const EVENT_CHOICES = [
  { contest: 'WFD', year: 2027, label: 'Winter Field Day 2027 (23–24 Jan)', starts: '2027-01-23' },
  { contest: 'ARRL-FD', year: 2027, label: 'ARRL Field Day 2027', starts: '2027-06-26' },
  { contest: 'ARRL-FD', year: 2026, label: 'ARRL Field Day 2026' },
];

// rulesFor(event) or rulesFor(year) (ARRL Field Day).
function rulesFor(arg) {
  const ev = arg && typeof arg === 'object' ? arg : { year: arg };
  if (isGeneral(ev)) return { ...GENERAL, name: ev.name || GENERAL.name };
  const table = CONTESTS[ev.contest] || FIELD_DAY;
  if (table[ev.year]) return table[ev.year];
  if (table === FIELD_DAY) return FIELD_DAY[DEFAULT_YEAR];
  const years = Object.keys(table).map(Number).sort((a, b) => b - a);
  return table[years[0]];
}

// The id QSOs and the dashboard use for an event: FD2027, WFD2027, SE-RACE-DAY-1A2B.
function eventIdFor(ev = {}) {
  if (isGeneral(ev)) return ev.special || GENERAL_ID;
  return `${ev.contest === 'WFD' ? 'WFD' : 'FD'}${ev.year || DEFAULT_YEAR}`;
}

// When contacts count, as { start, end } in ms (end is the first moment after).
// Field Day is the 4th full weekend of June, 1800z Saturday to 2059z Sunday
// (https://www.arrl.org/field-day-rules); Winter Field Day the 4th full weekend
// of January, 1600z Saturday to 2159z Sunday (2027 rules v3). Null for other logs.
function contestWindow(ev) {
  if (isGeneral(ev)) return null;
  const wfd = ev.contest === 'WFD';
  const year = ev.year || DEFAULT_YEAR;
  const month = wfd ? 0 : 5;
  const saturday = 1 + (6 - new Date(Date.UTC(year, month, 1)).getUTCDay()) + 21;
  return { start: Date.UTC(year, month, saturday, wfd ? 16 : 18), end: Date.UTC(year, month, saturday + 1, wfd ? 22 : 21) };
}

// Class sent in the exchange: transmitter count (1-99) and a letter. ARRL Field
// Day uses A-F; Winter Field Day uses H, I, O or M. DX stations send one too.
function parseClass(text, letters = 'ABCDEF') {
  const m = /^([1-9][0-9]?)([A-Z])$/.exec(String(text || '').trim().toUpperCase());
  if (!m || !letters.includes(m[2])) return null;
  return { transmitters: Number(m[1]), letter: m[2], text: m[1] + m[2] };
}

module.exports = { FIELD_DAY, WINTER_FIELD_DAY, DEFAULT_YEAR, EVENT_CHOICES, GENERAL_ID, isGeneral, isGeneralId, isPublic, specialEventId, rulesFor, eventIdFor, contestWindow, parseClass };
