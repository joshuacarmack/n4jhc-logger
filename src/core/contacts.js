'use strict';

// Search and filter the log for display: the logger's find box and the admin
// dashboard's contact list. Newest first, each contact flagged if it is a dupe.

const { BAND_IDS } = require('./bands');
const { findDupes } = require('./scoring');

const SEARCHED = ['call', 'section', 'band', 'mode', 'operator', 'class', 'station_name', 'name', 'qth', 'state', 'grid', 'notes', 'their_parks'];

// Every word typed has to appear somewhere in the contact.
function matchesText(q, text) {
  const words = String(text || '').trim().toUpperCase().split(/\s+/).filter(Boolean);
  return words.every((w) => SEARCHED.some((f) => String(q[f] || '').toUpperCase().includes(w)));
}

const uniq = (list) => [...new Set(list.filter(Boolean))];

// qsos: the current event's log, oldest first (store.allQsos()).
// total counts the whole log, matched counts what the filters leave, and rows
// is at most `limit` of those. The choices always come from the whole log.
function listContacts(qsos, { text = '', band = '', group = '', station = '', operator = '', dupesOnly = false, limit = 200 } = {}) {
  const dupes = findDupes(qsos);
  const hits = qsos.filter((q) => (!band || q.band === band) && (!group || q.mode_group === group)
    && (!station || q.station_name === station) && (!operator || q.operator === operator)
    && (!dupesOnly || dupes.has(q.id)) && matchesText(q, text));
  return {
    total: qsos.length,
    matched: hits.length,
    rows: hits.reverse().slice(0, limit).map((q) => ({
      id: q.id, ts_epoch: q.ts_epoch, call: q.call, class: q.class, section: q.section, band: q.band, mode: q.mode,
      rst_sent: q.rst_sent, rst_rcvd: q.rst_rcvd, name: q.name, qth: q.qth, state: q.state, notes: q.notes, their_parks: q.their_parks,
      freq_khz: q.freq_khz, operator: q.operator, station_name: q.station_name, role: q.role, dupe: dupes.has(q.id),
    })),
    choices: {
      bands: BAND_IDS.filter((b) => qsos.some((q) => q.band === b)),
      stations: uniq(qsos.map((q) => q.station_name)).sort(),
      operators: uniq(qsos.map((q) => q.operator)).sort(),
    },
  };
}

module.exports = { listContacts, matchesText };
