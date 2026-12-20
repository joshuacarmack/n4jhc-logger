'use strict';

const { getBand } = require('./bands');
const { rulesFor } = require('./rules');
const { findDupes, computeScore } = require('./scoring');

const CAB_MODE = { PH: 'PH', CW: 'CW', DG: 'DG' };

function pad(s, n) {
  return String(s).padEnd(n, ' ');
}

// Cabrillo 3.0 for ARRL Field Day (CONTEST: ARRL-FD) and Winter Field Day
// (CONTEST: WFD). Same QSO line layout for both. Dupes are left out; for Winter
// Field Day so are QSOs in modes WFDA bans (FT8, FT4).
// event: { call, gotaCall, class, section, power, year, club, operators, soapbox }.
function toCabrillo(qsos, event = {}, claims = {}, { createdBy = 'N4JHC Logger 0.1.0' } = {}) {
  const rules = rulesFor(event);
  const live = qsos.filter((q) => !q.deleted);
  const dupes = findDupes(live);
  const score = computeScore(live, event, claims);
  const power = rules.power.find((p) => p.id === event.power) || rules.power.find((p) => p.id === 'low');
  const ops = event.operators && event.operators.length
    ? event.operators
    : [...new Set(live.map((q) => q.operator).filter(Boolean))].sort();

  const wfd = rules.contest === 'WFD';
  const banned = new Set(rules.bannedModes || []);
  const lines = [
    'START-OF-LOG: 3.0',
    `CONTEST: ${rules.contestId}`,
    `CALLSIGN: ${event.call || ''}`,
    `LOCATION: ${event.section || ''}`,
  ];
  if (!wfd) lines.push(`ARRL-SECTION: ${event.section || ''}`, 'CATEGORY-OPERATOR: MULTI-OP');
  lines.push(`CATEGORY-POWER: ${power.cabrillo}`, `CLAIMED-SCORE: ${score.total}`);
  if (event.club) lines.push(`CLUB: ${event.club}`);
  if (ops.length) lines.push(`OPERATORS: ${ops.join(' ')}`);
  if (!wfd && event.gotaCall) lines.push(`SOAPBOX: GOTA station ${event.gotaCall}, ${score.gotaQsos} QSOs`);
  if (event.soapbox) lines.push(`SOAPBOX: ${event.soapbox}`);
  lines.push(`CREATED-BY: ${createdBy}`);

  for (const q of live) {
    if (dupes.has(q.id) || banned.has(q.mode)) continue;
    const band = getBand(q.band);
    let freq = band ? band.cabrillo : '';
    if (q.freq_khz && band && band.edgeKhz < 30000) freq = String(Math.round(q.freq_khz));
    const myCall = q.role === 'gota' ? (event.gotaCall || event.call) : event.call;
    lines.push([
      'QSO:',
      pad(freq, 5),
      CAB_MODE[q.mode_group] || 'PH',
      q.ts.slice(0, 10),
      q.ts.slice(11, 16).replace(':', ''),
      pad(myCall || '', 13),
      pad(event.class || '', 3),
      pad(event.section || '', 5),
      pad(q.call, 13),
      pad(q.class, 3),
      q.section,
    ].join(' ').trimEnd());
  }
  lines.push('END-OF-LOG:');
  return lines.join('\r\n') + '\r\n';
}

module.exports = { toCabrillo };
