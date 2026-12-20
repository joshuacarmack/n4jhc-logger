'use strict';

// Field Day submission summary: one printable page with everything the ARRL
// web entry form asks for, and the proof notes for each bonus claimed.

const { buildStats } = require('./stats');
const { rulesFor, parseClass } = require('./rules');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Which bonuses apply to this entry's class letter, each with its claim and note.
// For Winter Field Day the list is the objectives (om = multiplier, no points).
function bonusChecklist(event, claims = {}, notes = {}, score = null) {
  const rules = rulesFor(event);
  if (rules.scoring === 'objectives') {
    const lines = new Map(((score && score.objectiveLines) || []).map((l) => [l.id, l]));
    return rules.objectives.map((o) => {
      const line = lines.get(o.id);
      const claimed = score ? Boolean(line) : Boolean(claims[o.id]);
      const implied = Boolean(line && line.implied);
      const note = String(notes[o.id] || '').trim();
      return { id: o.id, label: o.label, om: o.om, derived: Boolean(o.derived), implied, per: null, each: o.om, max: null, applies: true, claimed, count: claimed ? 1 : 0, points: 0, note, needsProof: claimed && !o.derived && !implied && !note };
    });
  }
  const cls = parseClass(event.class || '', rules.classLetters);
  const letter = cls ? cls.letter : '';
  return rules.bonuses.map((b) => {
    const claim = claims[b.id];
    const count = b.per ? Math.max(0, Number(claim) || 0) : (claim ? 1 : 0);
    const points = Math.min(b.points * count, b.max || Infinity);
    const note = String(notes[b.id] || '').trim();
    return {
      id: b.id, label: b.label, per: b.per || null, each: b.points, max: b.max || null,
      applies: !letter || b.classes.includes(letter),
      claimed: points > 0, count, points, note, needsProof: points > 0 && !note,
    };
  });
}

function buildSummary({ qsos, event, claims = {}, notes = {}, operators = [], generatedAt = new Date(), version = '' }) {
  const stats = buildStats(qsos, event, claims, generatedAt.getTime());
  const sc = stats.score;
  const rules = rulesFor(event);
  const list = bonusChecklist(event, claims, notes, sc);
  const wfd = rules.scoring === 'objectives';
  const cls = parseClass(event.class || '', rules.classLetters);
  const claimed = list.filter((b) => b.claimed);
  const open = list.filter((b) => b.applies && !b.claimed);
  const bands = Object.entries(stats.matrix).filter(([, m]) => m.PH + m.CW + m.DG > 0);
  const colTotal = (g) => bands.reduce((n, [, m]) => n + m[g], 0);
  const live = qsos.filter((q) => !q.deleted);
  const times = live.map((q) => q.ts_epoch).sort((a, b) => a - b);
  const fmt = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + 'z';
  const opNames = Object.fromEntries(operators.map((o) => [o.call, o.name]));
  const opRows = Object.entries(stats.operators).sort((a, b) => b[1] - a[1]);
  const warnings = [];
  for (const b of claimed) if (b.needsProof) warnings.push(`${b.label}: claimed with no proof note.`);
  for (const b of claimed) if (!b.applies) warnings.push(`${b.label}: does not apply to class ${event.class}.`);
  if (!event.call) warnings.push('No club call set in Setup.');

  const fdScore = () => `<h2>Score</h2>
<table>
<tr><td>CW QSOs × ${rules.pointsByModeGroup.CW}</td><td class="n">${sc.byModeGroup.CW * rules.pointsByModeGroup.CW}</td></tr>
<tr><td>Digital QSOs × ${rules.pointsByModeGroup.DG}</td><td class="n">${sc.byModeGroup.DG * rules.pointsByModeGroup.DG}</td></tr>
<tr><td>Phone QSOs × ${rules.pointsByModeGroup.PH}</td><td class="n">${sc.byModeGroup.PH * rules.pointsByModeGroup.PH}</td></tr>
<tr><td>QSO points</td><td class="n">${sc.qsoPoints}</td></tr>
<tr><td>Power multiplier</td><td class="n">× ${sc.multiplier}</td></tr>
<tr><td>QSO score</td><td class="n">${sc.qsoPoints * sc.multiplier}</td></tr>
<tr><td>Bonus points</td><td class="n">${sc.bonus}</td></tr>
<tr><td>GOTA bonus (${sc.gotaQsos} QSOs)</td><td class="n">${sc.gotaBonus}</td></tr>
<tr class="total"><td>Claimed score</td><td class="n">${sc.total}</td></tr></table>
<h2>Bonus points claimed</h2>
${claimed.length ? `<table><tr><th>Bonus</th><th class="n">Count</th><th class="n">Points</th><th>Proof</th></tr>
${claimed.map((b) => `<tr><td>${esc(b.label)}</td><td class="n">${b.per ? b.count : ''}</td><td class="n">${b.points}</td><td>${b.note ? esc(b.note) : '<b>No proof note</b>'}</td></tr>`).join('')}
<tr class="total"><td>Total</td><td></td><td class="n">${sc.bonus}</td><td></td></tr></table>` : '<p>None yet.</p>'}
${open.length ? `<h2>Bonuses not claimed (that apply to class ${esc(event.class)})</h2><table>${open.map((b) => `<tr><td class="box">☐</td><td>${esc(b.label)}</td><td class="n">${b.per ? `${b.each} each, up to ${b.max}` : b.each}</td><td>${esc(b.note)}</td></tr>`).join('')}</table>` : ''}
`;
  const wfdScore = () => {
    const done = list.filter((o) => o.claimed);
    const notDone = list.filter((o) => !o.claimed);
    return `<h2>Score</h2>
<table>
<tr><td>CW QSOs × ${rules.pointsByModeGroup.CW}</td><td class="n">${sc.byModeGroup.CW * rules.pointsByModeGroup.CW}</td></tr>
<tr><td>Digital QSOs × ${rules.pointsByModeGroup.DG}</td><td class="n">${sc.byModeGroup.DG * rules.pointsByModeGroup.DG}</td></tr>
<tr><td>Phone QSOs × ${rules.pointsByModeGroup.PH}</td><td class="n">${sc.byModeGroup.PH * rules.pointsByModeGroup.PH}</td></tr>
<tr><td>QSO points</td><td class="n">${sc.qsoPoints}</td></tr>
<tr><td>Objective multipliers (${sc.om}) + 1</td><td class="n">× ${sc.multiplier}</td></tr>
<tr class="total"><td>Claimed score</td><td class="n">${sc.total}</td></tr></table>
<p class="muted">Bands with 3+ QSOs: ${sc.bandsWith3}.${sc.bannedQsos ? ` ${sc.bannedQsos} QSOs in banned modes (FT8/FT4) score nothing and are left out of the Cabrillo file.` : ''}</p>
<h2>Objectives completed</h2>
${done.length ? `<table><tr><th>Objective</th><th class="n">Multiplier</th><th>Proof</th></tr>
${done.map((o) => `<tr><td>${esc(o.label)}</td><td class="n">${o.om}</td><td>${o.derived ? 'From the log' : o.implied ? 'Comes with 100% alternative power' : o.note ? esc(o.note) : '<b>No proof note</b>'}</td></tr>`).join('')}
<tr class="total"><td>Total</td><td class="n">${sc.om}</td><td></td></tr></table>` : '<p>None yet.</p>'}
${notDone.length ? `<h2>Objectives not done</h2><table>${notDone.map((o) => `<tr><td class="box">☐</td><td>${esc(o.label)}</td><td class="n">×${o.om}</td><td>${esc(o.note)}</td></tr>`).join('')}</table>` : ''}`;
  };
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(event.call)} ${esc(rules.name)} ${esc(event.year || '')} summary</title>
<style>
  body { font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #000; margin: 24px; max-width: 900px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 20px 0 6px; border-bottom: 2px solid #000; }
  table { border-collapse: collapse; width: 100%; } td, th { border: 1px solid #888; padding: 3px 6px; text-align: left; vertical-align: top; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; } tr.total td { font-weight: 700; border-top: 2px solid #000; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px 16px; } .grid div b { display: block; font-size: 16px; }
  .warn { background: #fff4d6; border: 2px solid #8a4b00; padding: 6px 10px; } .muted { color: #444; } .box { width: 14px; }
  @media print { body { margin: 0; } .noprint { display: none; } h2 { break-after: avoid; } }
</style></head><body>
<h1>${esc(event.call)} ${esc(rules.name)} ${esc(event.year || '')} entry summary</h1>
<p class="muted">${esc(event.club || '')} · generated ${fmt(generatedAt.getTime())} by N4JHC Logger ${esc(version)}</p>
${warnings.length ? `<div class="warn"><b>Check before submitting:</b><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
<h2>Entry</h2>
<div class="grid">
  <div>Call<b>${esc(event.call)}</b></div><div>Class<b>${esc(event.class)}</b></div><div>Section<b>${esc(event.section)}</b></div><div>Power<b>${wfd ? esc((rules.power.find((p) => p.id === event.power) || rules.power[1]).cabrillo) : `${esc(sc.powerLabel)} (×${sc.multiplier})`}</b></div>
  <div>${wfd ? 'Category' : 'GOTA call'}<b>${wfd ? esc((rules.categories || {})[(cls || {}).letter] || '—') : esc(event.gotaCall || '—')}</b></div><div>Operators<b>${opRows.length}</b></div><div>First QSO<b>${times.length ? fmt(times[0]) : '—'}</b></div><div>Last QSO<b>${times.length ? fmt(times[times.length - 1]) : '—'}</b></div>
</div>
<h2>QSOs by band and mode</h2>
<table><tr><th>Band</th><th class="n">CW</th><th class="n">Digital</th><th class="n">Phone</th><th class="n">Total</th></tr>
${bands.map(([b, m]) => `<tr><td>${esc(b)}</td><td class="n">${m.CW}</td><td class="n">${m.DG}</td><td class="n">${m.PH}</td><td class="n">${m.PH + m.CW + m.DG}</td></tr>`).join('')}
<tr class="total"><td>Total</td><td class="n">${colTotal('CW')}</td><td class="n">${colTotal('DG')}</td><td class="n">${colTotal('PH')}</td><td class="n">${colTotal('CW') + colTotal('DG') + colTotal('PH')}</td></tr></table>
<p class="muted">${wfd ? '' : 'Counts include GOTA. '} Dupes removed: ${sc.dupes}. Sections worked: ${stats.sectionsWorked.length}.</p>
${wfd ? wfdScore() : fdScore()}
<h2>Operators</h2>
<table><tr><th>Call</th><th>Name</th><th class="n">QSOs</th></tr>${opRows.map(([c, n]) => `<tr><td>${esc(c)}</td><td>${esc(opNames[c] || '')}</td><td class="n">${n}</td></tr>`).join('')}</table>
<h2>To submit</h2>
${wfd
    ? `<ol><li>Export Cabrillo from the logger (Setup › Backups and export) and name it after the call, like ${esc(event.call)}.log.</li><li>Upload it at winterfieldday.org by 1 March, tick the objectives above on the form and attach the Bulletin copy.</li></ol>`
    : `<ol><li>Export Cabrillo from the logger (Setup › Backups and export).</li><li>Open the ARRL Field Day entry web app, enter the numbers above and upload the Cabrillo file.</li><li>Upload the proof for each bonus (photos, messages, the W1AW bulletin copy, and so on).</li></ol>`}
</body></html>`;
  return { html, warnings, bonuses: list, score: sc };
}

module.exports = { buildSummary, bonusChecklist };
