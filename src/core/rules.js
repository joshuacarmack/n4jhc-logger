'use strict';

// ARRL Field Day rules, one entry per year. Source: https://www.arrl.org/field-day-rules
// (2026 rules, revised 2026-03-01, unchanged from 2025). A new year is a new entry here.
const FIELD_DAY = {
  2026: {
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

const DEFAULT_YEAR = 2026;

function rulesFor(year) {
  return FIELD_DAY[year] || FIELD_DAY[DEFAULT_YEAR];
}

// Field Day class: transmitter count (1-99) and a letter A-F, e.g. 3A. DX stations
// send their class too, so the class is always required.
const CLASS_RE = /^([1-9][0-9]?)([A-F])$/;

function parseClass(text) {
  const m = CLASS_RE.exec(String(text || '').trim().toUpperCase());
  if (!m) return null;
  return { transmitters: Number(m[1]), letter: m[2], text: m[1] + m[2] };
}

module.exports = { FIELD_DAY, DEFAULT_YEAR, rulesFor, parseClass };
