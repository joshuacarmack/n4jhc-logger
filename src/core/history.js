'use strict';

// Who changed or deleted each contact, worked out from the append-only change
// log. Nothing extra is stored: every station holds the same changes, so every
// station shows the same history, including edits made before this existed.

const FIELDS = [
  ['call', 'Call'], ['class', 'Class'], ['section', 'Section'], ['band', 'Band'], ['mode', 'Mode'], ['freq_khz', 'kHz'],
  ['ts_epoch', 'Time'], ['operator', 'Operator'], ['role', 'Role'], ['rst_sent', 'Report sent'], ['rst_rcvd', 'Report received'],
  ['name', 'Name'], ['qth', 'QTH'], ['state', 'State'], ['grid', 'Grid'], ['their_parks', 'Their parks'], ['notes', 'Notes'],
];

const value = (body, field) => body[field] ?? '';
const uniq = (list) => [...new Set(list.filter(Boolean))].sort();

// changes: every change to the contacts that were touched after being logged,
// oldest version first (store.changedContacts()). stationNames: origin -> name,
// for changes from versions that did not record who made them.
// Returns one entry per edit or delete, oldest first.
function buildHistory(changes, { stationNames = {}, inEvent = () => true } = {}) {
  const contacts = new Map(); // qso id -> { first, last, deleted }
  const out = [];
  for (const c of [...changes].sort((a, b) => (a.version < b.version ? -1 : a.version > b.version ? 1 : 0))) {
    const st = contacts.get(c.qso_id);
    if (!st) {
      // A delete whose contact has not synced yet: nothing to show until it does.
      if (c.op !== 'delete') contacts.set(c.qso_id, { first: c.body, last: c.body, deleted: false });
      continue;
    }
    const isDelete = c.op === 'delete';
    const fields = isDelete ? [] : FIELDS.filter(([f]) => value(st.last, f) !== value(c.body, f))
      .map(([field, label]) => ({ field, label, from: value(st.last, field), to: value(c.body, field) }));
    // An edit saved after a delete (from a station that had not heard of it) brings the contact back.
    const kind = isDelete ? 'delete' : st.deleted ? 'restore' : 'edit';
    const skip = (isDelete && st.deleted) || (kind === 'edit' && !fields.length);
    const was = st.last;
    st.deleted = isDelete;
    if (!isDelete) st.last = c.body;
    if (skip || !inEvent(st.last.event || '')) continue;
    const by = c.body.by;
    const q = st.last;
    out.push({
      id: c.id, qso_id: c.qso_id, at: Number(String(c.version).split('.')[0]), kind, fields,
      by: (by && by.operator) || '', station: (by && by.station) || stationNames[c.origin] || '', known: Boolean(by),
      call: q.call, was: was.call, band: q.band, mode: q.mode, class: q.class || '', section: q.section || '', state: q.state || '',
      logged_at: st.first.ts_epoch, logged_by: st.first.operator || '', logged_station: st.first.station_name || '',
    });
  }
  return out;
}

// Search and filter for the admin dashboard, newest first.
function listHistory(entries, { text = '', kind = '', station = '', operator = '', limit = 200 } = {}) {
  const words = text.trim().toUpperCase().split(/\s+/).filter(Boolean);
  const haystack = (e) => [e.call, e.was, e.by, e.station, e.band, e.mode, e.section, e.state, e.logged_by, e.logged_station,
    ...e.fields.filter((f) => f.field !== 'ts_epoch').flatMap((f) => [f.label, f.from, f.to])].join('\n').toUpperCase();
  const hits = entries.filter((e) => {
    if ((kind && e.kind !== kind) || (station && e.station !== station) || (operator && e.by !== operator)) return false;
    if (!words.length) return true;
    const hay = haystack(e);
    return words.every((w) => hay.includes(w));
  });
  return {
    total: entries.length,
    matched: hits.length,
    rows: hits.sort((a, b) => b.at - a.at).slice(0, limit),
    choices: { stations: uniq(entries.map((e) => e.station)), operators: uniq(entries.map((e) => e.by)) },
  };
}

module.exports = { buildHistory, listHistory };
