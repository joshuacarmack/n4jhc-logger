'use strict';

const { getBand, getMode } = require('./bands');
const { rulesFor } = require('./rules');
const { isState } = require('./states');
const { isPota, parkList } = require('./parks');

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
    ...(isPota(event) ? parkFields(event, event.parks || [], parkList(q.their_parks)) : []),
    field('APP_N4JHC_EVENT', rules.name),
  ];
}

// Our parks and theirs, for other logging programs. SIG_INFO holds one park, so
// the full lists go in the POTA_REF fields. The files for pota.app are toPotaFiles().
function parkFields(event, ours, theirs) {
  return [
    ...sigFields(ours[0], event.section, theirs[0]),
    field('MY_POTA_REF', ours.join(',')),
    field('POTA_REF', theirs.join(',')),
  ];
}

function sigFields(ourPark, ourState, theirPark) {
  return [
    field('MY_SIG', ourPark ? 'POTA' : ''), field('MY_SIG_INFO', ourPark),
    field('MY_STATE', isState(ourState) ? ourState : ''),
    field('SIG', theirPark ? 'POTA' : ''), field('SIG_INFO', theirPark),
  ];
}

function header(program, version) {
  const now = new Date().toISOString();
  return `N4JHC Logger ADIF export\n${field('ADIF_VER', '3.1.4')}${field('PROGRAMID', program)}${field('PROGRAMVERSION', version)}${field('CREATED_TIMESTAMP', `${ymd(now)} ${hms(now)}`)}\n<EOH>\n`;
}

// Who, when and on what: the fields every export starts with.
function contactFields(q, stationCall) {
  const band = getBand(q.band);
  const mode = getMode(q.mode);
  const freqMhz = q.freq_khz ? (q.freq_khz / 1000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '') : '';
  return [
    field('CALL', q.call),
    field('QSO_DATE', ymd(q.ts)),
    field('TIME_ON', hms(q.ts)),
    field('BAND', band ? band.adif : q.band),
    field('MODE', mode ? mode.adif.mode : q.mode),
    field('SUBMODE', mode ? mode.adif.submode : ''),
    field('FREQ', freqMhz),
    field('STATION_CALLSIGN', stationCall),
    field('OPERATOR', q.operator),
  ];
}

const record = (fields) => `${fields.join('').trimEnd()} <EOR>\n`;

// ADIF 3 export. event: { call, gotaCall, class, section, year }, and name for
// general and special event logs.
function toAdif(qsos, event = {}, { program = 'N4JHC Logger', version = '0.1.0' } = {}) {
  const rules = rulesFor(event);
  let out = header(program, version);
  for (const q of qsos) {
    if (q.deleted) continue;
    const stationCall = q.role === 'gota' ? (event.gotaCall || event.call) : event.call;
    out += record([...contactFields(q, stationCall), ...exchangeFields(q, event, rules), field('APP_N4JHC_ID', q.id)]);
  }
  return out;
}

// The files to upload at pota.app: one for each park we are in, as the rules ask,
// named the way POTA names them. A contact with someone in several parks gets a
// line for each of theirs, or only the first would count. Names, cities and notes
// stay out. Returns [{ name, park, text, lines }].
function toPotaFiles(qsos, event, { program = 'N4JHC Logger', version = '0.1.0' } = {}) {
  const live = qsos.filter((q) => !q.deleted);
  if (!live.length) return [];
  const first = live.reduce((a, q) => (q.ts < a ? q.ts : a), live[0].ts);
  return (event.parks || []).map((park) => {
    const records = live.flatMap((q) => {
      const theirs = parkList(q.their_parks);
      return (theirs.length ? theirs : ['']).map((their) => record([
        ...contactFields(q, event.call),
        field('RST_SENT', q.rst_sent), field('RST_RCVD', q.rst_rcvd),
        ...sigFields(park, event.section, their),
      ]));
    });
    return { name: `${event.call.replace(/\//g, '-')}@${park}-${ymd(first)}.adi`, park, text: header(program, version) + records.join(''), lines: records.length };
  });
}

module.exports = { toAdif, toPotaFiles };
