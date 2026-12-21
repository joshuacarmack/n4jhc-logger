'use strict';

// Turns a contact WSJT-X logged into a QSO in this station's log, with the same
// checks as one typed in: callsign, class, section, band, dupes, banned modes.

const { bandForFreq } = require('../core/bandplan');
const { getMode } = require('../core/bands');
const { ValidationError } = require('../core/log-store');

const WSJTX_MODES = new Set(['FT8', 'FT4']);
const SAME_QSO_MS = 2 * 60 * 1000;

// q: from wsjtx.qsoFromLogged / qsoFromAdif.
// opts: { station, bannedModes, contestName, general }. general: a special event or
// everyday log, which takes signal reports and grid instead of a contest exchange.
// Returns { logged: bool, qso?, text, kind: 'good' | 'warn' | 'bad' }.
function logWsjtxQso(store, q, { station = {}, bannedModes = [], contestName = 'this event', general = false } = {}) {
  const who = q.call || 'a station';
  if (!WSJTX_MODES.has(q.mode) || !getMode(q.mode)) {
    return { logged: false, kind: 'bad', text: `WSJT-X: ${who} in ${q.mode || 'an unknown mode'} was not logged. The logger takes FT8 and FT4 from WSJT-X; log other modes by hand.` };
  }
  const band = q.freqKhz ? bandForFreq(q.freqKhz, { general }) : null;
  if (!band) {
    return { logged: false, kind: 'bad', text: `WSJT-X: ${who} was not logged: ${q.freqKhz ? `${q.freqKhz.toFixed(1)} kHz is not in ${general ? 'an amateur' : 'a Field Day'} band` : 'no frequency came with it'}.` };
  }
  if (!general && (!q.class || !q.section)) {
    return { logged: false, kind: 'bad', text: `WSJT-X: ${who} was not logged: no Field Day exchange. In WSJT-X, turn on Settings › Advanced › Special operating activity › ARRL Field Day, then log ${who} by hand.` };
  }
  // The same contact twice (both WSJT-X messages, a resend, or a restart).
  const ts = q.tsEpoch || Date.now();
  const already = store.allQsos().find((x) => x.call === q.call && x.band === band && x.mode === q.mode && Math.abs(x.ts_epoch - ts) < SAME_QSO_MS);
  if (already) return { logged: false, kind: '', duplicate: true, text: `WSJT-X: ${who} is already in the log.` };

  const group = getMode(q.mode).group;
  const dupe = store.checkCall(q.call, band, group, station.role || 'main').dupe;
  let qso;
  try {
    qso = store.logQso({
      call: q.call, class: q.class, section: q.section, band, mode: q.mode,
      rst_sent: q.rstSent, rst_rcvd: q.rstRcvd, name: q.name, grid: q.grid, notes: q.comments,
      freq_khz: q.freqKhz ? Math.round(q.freqKhz * 10) / 10 : null,
      ts_epoch: ts,
      // The operator signed in at this station; WSJT-X's own operator field if nobody is.
      operator: station.operator || q.operator || '',
    }, station);
  } catch (err) {
    if (err instanceof ValidationError) return { logged: false, kind: 'bad', text: `WSJT-X: ${[who, q.class, q.section].filter(Boolean).join(' ')} was not logged: ${err.message.toLowerCase()}. Log it by hand.` };
    throw err;
  }
  store.clearParkedCall(qso.call);
  const banned = bannedModes.includes(qso.mode);
  const notes = [];
  if (dupe) notes.push('dupe, 0 points');
  if (banned) notes.push(`${qso.mode} is not allowed in ${contestName}: 0 points`);
  return {
    logged: true, qso, kind: dupe || banned ? 'warn' : 'good',
    text: `WSJT-X logged ${[qso.call, qso.class, qso.section, qso.grid].filter(Boolean).join(' ')} on ${qso.band} ${qso.mode}${notes.length ? ` (${notes.join('; ')})` : ''}`,
  };
}

module.exports = { logWsjtxQso, WSJTX_MODES };
