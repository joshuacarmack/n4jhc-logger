'use strict';

const { BAND_IDS, MODE_GROUPS } = require('./bands');
const { computeScore } = require('./scoring');
const { operatorStats, onAir } = require('./operator-stats');
const { isPota, potaStats } = require('./parks');

// Everything the score, sections and matrix panes need, from one pass over the log.
// opts.roster (the operator list) and opts.self / opts.peers (this station and
// its sync peers) add the Operators tab's numbers.
function buildStats(qsos, settings = {}, claims = {}, now = Date.now(), opts = {}) {
  const score = computeScore(qsos, settings, claims);
  const valid = qsos.filter((q) => !q.deleted && !score.dupeIds.has(q.id));

  const matrix = {};
  for (const b of BAND_IDS) matrix[b] = { PH: 0, CW: 0, DG: 0 };
  const sections = {};
  const states = {}; // general logging: state, province or country -> QSOs
  const operators = {};
  let last10 = 0;
  let last60 = 0;
  // Rates per station and per operator, and 10-minute buckets for the last 3 hours.
  const byStation = {};
  const byOperator = {};
  const buckets = Array(18).fill(0);
  const bucketMs = 10 * 60 * 1000;
  const rateRow = (map, k) => (map[k] = map[k] || { qsos: 0, last10: 0, last60: 0 });
  for (const q of valid) {
    const age = now - q.ts_epoch;
    const st = rateRow(byStation, q.station_name || '(unnamed)');
    const op = rateRow(byOperator, q.operator || '(none)');
    for (const r of [st, op]) {
      r.qsos += 1;
      if (age >= 0 && age <= bucketMs) r.last10 += 1;
      if (age >= 0 && age <= 6 * bucketMs) r.last60 += 1;
    }
    const b = Math.floor(age / bucketMs);
    if (age >= 0 && b < buckets.length) buckets[buckets.length - 1 - b] += 1;
    if (matrix[q.band]) matrix[q.band][q.mode_group] += 1;
    if (q.section) sections[q.section] = (sections[q.section] || 0) + 1;
    if (q.state) states[q.state] = (states[q.state] || 0) + 1;
    if (q.operator) operators[q.operator] = (operators[q.operator] || 0) + 1;
    if (age >= 0 && age <= 10 * 60 * 1000) last10 += 1;
    if (age >= 0 && age <= 60 * 60 * 1000) last60 += 1;
  }

  const { dupeIds, ...scoreOut } = score;
  return {
    score: scoreOut,
    matrix,
    modeGroups: MODE_GROUPS,
    sectionsWorked: Object.keys(sections).sort(),
    sectionCounts: sections,
    states,
    pota: isPota(settings) ? potaStats(valid, now) : null,
    operators,
    operatorStats: operatorStats(valid, { event: settings, roster: opts.roster || [], now }),
    onAir: opts.self ? onAir(valid, { self: opts.self, peers: opts.peers || [], roster: opts.roster || [], now }) : null,
    rate: { last10, last60, perHourFrom10: last10 * 6, byStation, byOperator, buckets, bucketMinutes: 10 },
  };
}

module.exports = { buildStats };
