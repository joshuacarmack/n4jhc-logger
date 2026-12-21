'use strict';

const { rulesFor, isGeneralId } = require('./rules');

// The dupe key: once per band per mode group. GOTA has its own callsign, so its
// contacts form a separate dupe space from the main and free VHF stations.
function dupeKey(q) {
  const space = q.role === 'gota' ? 'gota' : 'main';
  return `${space}|${q.call}|${q.band}|${q.mode_group}`;
}

// Given QSOs (any order, deleted already removed), return the ids that are dupes:
// every QSO after the first with the same key, by time then id. Two stations that
// work the same call while the network is split both keep their QSO; the later one
// is flagged here once the logs meet. General and special event logs have no
// dupes: working someone again is just another contact.
function findDupes(qsos) {
  const sorted = [...qsos].sort((a, b) => a.ts_epoch - b.ts_epoch || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const seen = new Set();
  const dupes = new Set();
  for (const q of sorted) {
    if (isGeneralId(q.event)) continue;
    const k = dupeKey(q);
    if (seen.has(k)) dupes.add(q.id);
    else seen.add(k);
  }
  return dupes;
}

function bonusPoints(rules, claims = {}) {
  let total = 0;
  const lines = [];
  for (const b of rules.bonuses) {
    const claim = claims[b.id];
    if (!claim) continue;
    const count = b.per ? Math.max(0, Number(claim) || 0) : 1;
    let pts = b.points * count;
    if (b.max) pts = Math.min(pts, b.max);
    if (pts > 0) {
      total += pts;
      lines.push({ id: b.id, label: b.label, points: pts });
    }
  }
  return { total, lines };
}

// Full score. settings: { year, power }. claims: bonus id -> true or a count.
// Winter Field Day: QSO points x (objective multipliers + 1). Some objectives
// come straight from the log; the rest are claimed (ticked) by the club.
function objectiveScore(rules, valid, settings, claims) {
  const banned = new Set(rules.bannedModes || []);
  const scoring = valid.filter((q) => !banned.has(q.mode));
  const byModeGroup = { PH: 0, CW: 0, DG: 0 };
  let qsoPoints = 0;
  const perBand = {};
  for (const q of scoring) {
    byModeGroup[q.mode_group] = (byModeGroup[q.mode_group] || 0) + 1;
    qsoPoints += rules.pointsByModeGroup[q.mode_group] || 0;
    perBand[q.band] = (perBand[q.band] || 0) + 1;
  }
  const bands3 = Object.values(perBand).filter((n) => n >= 3).length;
  const groups = Object.values(byModeGroup).filter((n) => n > 0).length;
  const derived = {
    'six-bands': bands3 >= 6,
    'twelve-bands': bands3 >= 12,
    'multi-mode': groups >= 2,
    qrp: settings.power === 'qrp',
  };
  const lines = [];
  let om = 0;
  for (const o of rules.objectives) {
    // WFDA: 100% alternative power also earns "station equipment on alternative power".
    const implied = o.id === 'alt-power-equipment' && Boolean(claims['alt-power-100']);
    const done = o.derived ? Boolean(derived[o.id]) : Boolean(claims[o.id]) || implied;
    if (done) { om += o.om; lines.push({ id: o.id, label: o.label, om: o.om, derived: Boolean(o.derived), implied: implied && !claims[o.id] }); }
  }
  return {
    qsos: valid.length,
    gotaQsos: 0,
    bannedQsos: valid.length - scoring.length,
    bandsWith3: bands3,
    byModeGroup,
    qsoPoints,
    multiplier: om + 1,
    powerLabel: `Objectives ${om} + 1`,
    om,
    objectiveLines: lines,
    bonus: 0,
    bonusLines: [],
    gotaBonus: 0,
    total: qsoPoints * (om + 1),
  };
}

// General logging: counts only. total is null because there is no score.
function countOnly(rules, qsos) {
  const live = qsos.filter((q) => !q.deleted);
  const byModeGroup = { PH: 0, CW: 0, DG: 0 };
  for (const q of live) byModeGroup[q.mode_group] = (byModeGroup[q.mode_group] || 0) + 1;
  return {
    contest: rules.contest, qsos: live.length, gotaQsos: 0, dupes: 0, byModeGroup, qsoPoints: 0, multiplier: 1, powerLabel: '',
    bonus: 0, bonusLines: [], gotaBonus: 0, total: null, dupeIds: new Set(),
  };
}

function computeScore(qsos, settings = {}, claims = {}) {
  const rules = rulesFor(settings);
  if (rules.scoring === 'none') return countOnly(rules, qsos);
  if (rules.scoring === 'objectives') {
    const live = qsos.filter((q) => !q.deleted);
    const dupes = findDupes(live);
    const out = objectiveScore(rules, live.filter((q) => !dupes.has(q.id)), settings, claims);
    return { ...out, contest: rules.contest, dupes: dupes.size, dupeIds: dupes };
  }
  const live = qsos.filter((q) => !q.deleted);
  const dupes = findDupes(live);
  const valid = live.filter((q) => !dupes.has(q.id));
  const main = valid.filter((q) => q.role !== 'gota');
  const gota = valid.filter((q) => q.role === 'gota');

  const byModeGroup = { PH: 0, CW: 0, DG: 0 };
  let qsoPoints = 0;
  for (const q of main) {
    byModeGroup[q.mode_group] = (byModeGroup[q.mode_group] || 0) + 1;
    qsoPoints += rules.pointsByModeGroup[q.mode_group] || 0;
  }
  const power = rules.power.find((p) => p.id === settings.power) || rules.power.find((p) => p.id === 'low');
  const bonus = bonusPoints(rules, claims);
  const gotaBonus = gota.length * rules.gotaBonusPerQso;
  const claimed = qsoPoints * power.multiplier + bonus.total + gotaBonus;

  return {
    contest: rules.contest,
    qsos: main.length,
    gotaQsos: gota.length,
    dupes: dupes.size,
    byModeGroup,
    qsoPoints,
    multiplier: power.multiplier,
    powerLabel: power.label,
    bonus: bonus.total,
    bonusLines: bonus.lines,
    gotaBonus,
    total: claimed,
    dupeIds: dupes,
  };
}

module.exports = { dupeKey, findDupes, computeScore, bonusPoints };
