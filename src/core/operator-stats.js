'use strict';

// Per-operator QSO stats and who is operating which station right now, for
// the Operators tab and the admin dashboard. Every station holds the whole
// log, so this works the same on any of them and covers every synced station.

const { BAND_IDS } = require('./bands');
const { rulesFor } = require('./rules');

const HOUR = 60 * 60 * 1000;

// Most QSOs in any 60-minute window. ts must be sorted ascending.
function bestHour(ts) {
  let best = 0; let at = null;
  for (let i = 0, j = 0; i < ts.length; i++) {
    while (ts[i] - ts[j] >= HOUR) j++;
    if (i - j + 1 > best) { best = i - j + 1; at = ts[j]; }
  }
  return { count: best, from: at };
}

// valid: the event's QSOs without deleted ones and dupes.
// roster: [{ call, name, license }] from Setup › Operators.
function operatorStats(valid, { event = {}, roster = [], now = Date.now() } = {}) {
  const points = rulesFor(event).pointsByModeGroup || {};
  const names = new Map(roster.map((o) => [o.call, o.name || '']));
  const ops = new Map();
  const sorted = valid.slice().sort((a, b) => a.ts_epoch - b.ts_epoch);
  for (const q of sorted) {
    const call = q.operator || '';
    let o = ops.get(call);
    if (!o) {
      o = { call, name: names.get(call) || '', qsos: 0, points: 0, modes: { PH: 0, CW: 0, DG: 0 }, bands: {}, cells: {}, last10: 0, last60: 0, firstAt: null, lastAt: null, lastStation: '', stations: {}, ts: [] };
      ops.set(call, o);
    }
    const age = now - q.ts_epoch;
    o.qsos += 1;
    if (q.role !== 'gota') o.points += points[q.mode_group] || 0;
    o.modes[q.mode_group] = (o.modes[q.mode_group] || 0) + 1;
    o.bands[q.band] = (o.bands[q.band] || 0) + 1;
    const cell = `${q.band} ${q.mode_group}`;
    o.cells[cell] = (o.cells[cell] || 0) + 1;
    if (age >= 0 && age <= 10 * 60 * 1000) o.last10 += 1;
    if (age >= 0 && age <= HOUR) o.last60 += 1;
    if (o.firstAt == null) o.firstAt = q.ts_epoch;
    o.lastAt = q.ts_epoch;
    o.lastStation = q.station_name || '';
    const sn = q.station_name || '(unnamed)';
    o.stations[sn] = (o.stations[sn] || 0) + 1;
    o.ts.push(q.ts_epoch);
  }
  // Signed-in operators with no QSOs yet still get a row.
  for (const r of roster) if (!ops.has(r.call)) ops.set(r.call, { call: r.call, name: r.name || '', qsos: 0, points: 0, modes: { PH: 0, CW: 0, DG: 0 }, bands: {}, cells: {}, last10: 0, last60: 0, firstAt: null, lastAt: null, lastStation: '', stations: {}, ts: [] });

  const total = valid.length;
  const list = [...ops.values()].map(({ ts, ...o }) => ({
    ...o,
    perHour: o.last10 * 6,
    bestHour: bestHour(ts),
    share: total ? o.qsos / total : 0,
  })).sort((a, b) => b.qsos - a.qsos || b.points - a.points || a.call.localeCompare(b.call));
  const bandsUsed = BAND_IDS.filter((b) => list.some((o) => o.bands[b]));
  return { operators: list, bandsUsed, total };
}

// Who is on each station now. self: this station { id, name, operator, band,
// mode, role }; peers: the sync peer list. A station's current run is its
// latest QSOs back to the first one logged by someone else.
function onAir(valid, { self, peers = [], roster = [], now = Date.now() }) {
  const names = new Map(roster.map((o) => [o.call, o.name || '']));
  const byStation = new Map();
  for (const q of valid) {
    if (!byStation.has(q.station_id)) byStation.set(q.station_id, []);
    byStation.get(q.station_id).push(q);
  }
  for (const l of byStation.values()) l.sort((a, b) => b.ts_epoch - a.ts_epoch);
  const row = (s, extra) => {
    const log = byStation.get(s.id) || [];
    let run = 0; let since = null;
    for (const q of log) {
      if ((q.operator || '') !== (s.operator || '')) break;
      run += 1; since = q.ts_epoch;
    }
    return {
      id: s.id, name: s.name || '', operator: s.operator || '', operatorName: names.get(s.operator) || '',
      band: s.band || '', mode: s.mode || '', role: s.role || 'main',
      run, runSince: since, lastQsoAt: log[0] ? log[0].ts_epoch : null,
      last60: log.filter((q) => now - q.ts_epoch <= HOUR && (q.operator || '') === (s.operator || '')).length,
      ...extra,
    };
  };
  const rows = [row(self, { self: true, online: true, lastSeen: now })];
  for (const p of peers) {
    if (!p.lastSeen || p.id === self.id) continue;
    rows.push(row(p, { self: false, online: Boolean(p.online), lastSeen: p.lastSeen }));
  }
  // The same call signed in on two stations at once is usually a forgotten sign-out.
  const seen = {};
  for (const r of rows) if (r.online && r.operator) (seen[r.operator] = seen[r.operator] || []).push(r.name || '(unnamed)');
  const doubled = Object.entries(seen).filter(([, s]) => s.length > 1).map(([call, stations]) => ({ call, stations }));
  rows.sort((a, b) => Number(b.online) - Number(a.online) || (a.name || '').localeCompare(b.name || ''));
  return { stations: rows, doubled };
}

module.exports = { operatorStats, onAir, bestHour };
