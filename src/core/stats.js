'use strict';

const { BAND_IDS, MODE_GROUPS } = require('./bands');
const { computeScore } = require('./scoring');

// Everything the score, sections and matrix panes need, from one pass over the log.
function buildStats(qsos, settings = {}, claims = {}, now = Date.now()) {
  const score = computeScore(qsos, settings, claims);
  const valid = qsos.filter((q) => !q.deleted && !score.dupeIds.has(q.id));

  const matrix = {};
  for (const b of BAND_IDS) matrix[b] = { PH: 0, CW: 0, DG: 0 };
  const sections = {};
  const operators = {};
  let last10 = 0;
  let last60 = 0;
  for (const q of valid) {
    if (matrix[q.band]) matrix[q.band][q.mode_group] += 1;
    sections[q.section] = (sections[q.section] || 0) + 1;
    if (q.operator) operators[q.operator] = (operators[q.operator] || 0) + 1;
    const age = now - q.ts_epoch;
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
    operators,
    rate: { last10, last60, perHourFrom10: last10 * 6 },
  };
}

module.exports = { buildStats };
