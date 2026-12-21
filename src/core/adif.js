'use strict';

const { getBand, getMode } = require('./bands');
const { rulesFor } = require('./rules');
const { isState } = require('./states');

function field(name, value) {
  if (value === null || value === undefined || value === '') return '';
  const v = String(value);
  // ADIF counts the length in bytes of the value as written.
  return `<${name}:${Buffer.byteLength(v, 'utf8')}>${v} `;
}

function ymd(iso) {
  return iso.slice(0, 10).replace(/-/g, '');
}

function hms(iso) {
  return iso.slice(11, 19).replace(/:/g, '');
}

// What was sent and received: the contest exchange, or the free-form details of
// a general contact. ADIF's STATE takes only state and province codes, so any
// other text in the State box (a country) goes at the end of QTH.
function exchangeFields(q, event, rules) {
  if (rules.scoring !== 'none') {
    return [
      field('CONTEST_ID', rules.adifContestId),
      field('CLASS', q.class),
      field('ARRL_SECT', q.section === 'DX' || q.section === 'MX' ? '' : q.section),
      field('SRX_STRING', `${q.class} ${q.section}`),
      field('STX_STRING', [event.class, event.section].filter(Boolean).join(' ')),
    ];
  }
  const coded = isState(q.state);
  return [
    field('RST_SENT', q.rst_sent),
    field('RST_RCVD', q.rst_rcvd),
    field('NAME', q.name),
    field('QTH', [q.qth, coded ? '' : q.state].filter(Boolean).join(', ')),
    field('STATE', coded ? q.state : ''),
    field('GRIDSQUARE', q.grid),
    field('COMMENT', q.notes),
    field('APP_N4JHC_EVENT', rules.name),
  ];
}

// ADIF 3 export. event: { call, gotaCall, class, section, year }, and name for
// general and special event logs.
function toAdif(qsos, event = {}, { program = 'N4JHC Logger', version = '0.1.0' } = {}) {
  const rules = rulesFor(event);
  const now = new Date().toISOString();
  let out = `N4JHC Logger ADIF export\n${field('ADIF_VER', '3.1.4')}${field('PROGRAMID', program)}${field('PROGRAMVERSION', version)}${field('CREATED_TIMESTAMP', `${ymd(now)} ${hms(now)}`)}\n<EOH>\n`;
  for (const q of qsos) {
    if (q.deleted) continue;
    const band = getBand(q.band);
    const mode = getMode(q.mode);
    const stationCall = q.role === 'gota' ? (event.gotaCall || event.call) : event.call;
    const freqMhz = q.freq_khz ? (q.freq_khz / 1000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : '';
    out += [
      field('CALL', q.call),
      field('QSO_DATE', ymd(q.ts)),
      field('TIME_ON', hms(q.ts)),
      field('BAND', band ? band.adif : q.band),
      field('MODE', mode ? mode.adif.mode : q.mode),
      field('SUBMODE', mode ? mode.adif.submode : ''),
      field('FREQ', freqMhz),
      field('STATION_CALLSIGN', stationCall),
      field('OPERATOR', q.operator),
      ...exchangeFields(q, event, rules),
      field('APP_N4JHC_ID', q.id),
    ].join('').trimEnd() + ' <EOR>\n';
  }
  return out;
}

module.exports = { toAdif };
