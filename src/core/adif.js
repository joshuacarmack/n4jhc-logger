'use strict';

const { getBand, getMode } = require('./bands');
const { rulesFor } = require('./rules');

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

// ADIF 3 export. event: { call, gotaCall, class, section, year }.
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
      field('CONTEST_ID', rules.adifContestId),
      field('CLASS', q.class),
      field('ARRL_SECT', q.section === 'DX' || q.section === 'MX' ? '' : q.section),
      field('SRX_STRING', `${q.class} ${q.section}`),
      field('STX_STRING', [event.class, event.section].filter(Boolean).join(' ')),
      field('APP_N4JHC_ID', q.id),
    ].join('').trimEnd() + ' <EOR>\n';
  }
  return out;
}

module.exports = { toAdif };
