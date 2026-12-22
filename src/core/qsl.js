'use strict';

// Pages to print from the log: QSL card labels, a list of who to send cards to,
// and a report of the contacts. Each builder returns one HTML page, which the
// main process turns into a PDF, so labels land where they should on the sheet.

const { BAND_IDS } = require('./bands');
const { rulesFor, eventIdFor, GENERAL_ID } = require('./rules');
const { isPota } = require('./parks');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

// US Letter label sheets, in inches. rows: how many contacts fit on one
// label at a text size of pt points.
const LABEL_SHEETS = [
  { id: '5160', name: 'Avery 5160 or 8160: 30 labels, 1 × 2⅝ in', across: 3, down: 10, width: 2.625, height: 1, pitchX: 2.75, pitchY: 1, left: 0.1875, top: 0.5, rows: 3, pt: 7.5 },
  { id: '5161', name: 'Avery 5161 or 8161: 20 labels, 1 × 4 in', across: 2, down: 10, width: 4, height: 1, pitchX: 4.1875, pitchY: 1, left: 0.15625, top: 0.5, rows: 3, pt: 7.5 },
  { id: '5162', name: 'Avery 5162 or 8162: 14 labels, 1⅓ × 4 in', across: 2, down: 7, width: 4, height: 4 / 3, pitchX: 4.1875, pitchY: 4 / 3, left: 0.15625, top: 5 / 6, rows: 5, pt: 8 },
  { id: '5163', name: 'Avery 5163 or 8163: 10 labels, 2 × 4 in', across: 2, down: 5, width: 4, height: 2, pitchX: 4.1875, pitchY: 2, left: 0.15625, top: 0.5, rows: 8, pt: 9 },
];

const CLOSINGS = [
  { id: 'tnx', text: 'Tnx QSL, 73' },
  { id: 'pse', text: 'Pse QSL, 73' },
  { id: '73', text: '73' },
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The month in letters: 03/04 means different days in different countries.
const day = (q) => `${q.ts.slice(8, 10)} ${MONTHS[Number(q.ts.slice(5, 7)) - 1]} ${q.ts.slice(0, 4)}`;
const time = (q) => q.ts.slice(11, 16);

const callList = (text) => [...new Set(String(text || '').toUpperCase().split(/[\s,;]+/).filter(Boolean))];
// K1ABC also finds K1ABC/P and VE3/K1ABC.
const isCall = (q, call) => q.call === call || q.call.split('/').includes(call);

// calls: typed list, empty for everyone. from and to: UTC dates (YYYY-MM-DD), both included.
function pickContacts(qsos, { calls = '', from = '', to = '' } = {}) {
  const wanted = callList(calls);
  const inDates = qsos.filter((q) => !q.deleted && (!from || q.ts.slice(0, 10) >= from) && (!to || q.ts.slice(0, 10) <= to));
  return {
    rows: inDates.filter((q) => !wanted.length || wanted.some((c) => isCall(q, c))).sort((a, b) => a.ts_epoch - b.ts_epoch),
    notFound: wanted.filter((c) => !inDates.some((q) => isCall(q, c))),
  };
}

const ourCall = (q, event) => (q.role === 'gota' && event.gotaCall) || event.call || '';

// One entry per station worked, in call order. A club call and a GOTA call are
// different stations, so each needs its own card.
function byStation(rows, event) {
  const cards = new Map();
  for (const q of rows) {
    const key = `${q.call} ${ourCall(q, event)}`;
    if (!cards.has(key)) cards.set(key, { call: q.call, from: ourCall(q, event), qsos: [] });
    cards.get(key).qsos.push(q);
  }
  return [...cards.values()].sort((a, b) => a.call.localeCompare(b.call) || a.from.localeCompare(b.from));
}

const sheetFor = (id) => LABEL_SHEETS.find((s) => s.id === id) || LABEL_SHEETS[0];
const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));

// A station with more contacts than fit gets another label.
function planLabels(rows, event, { sheet: sheetId, start = 1 } = {}) {
  const sheet = sheetFor(sheetId);
  const perSheet = sheet.across * sheet.down;
  const skip = clamp(Math.floor(Number(start) || 1), 1, perSheet) - 1;
  const labels = byStation(rows, event).flatMap((card) => {
    const of = Math.ceil(card.qsos.length / sheet.rows);
    return Array.from({ length: of }, (_, i) => ({ ...card, qsos: card.qsos.slice(i * sheet.rows, (i + 1) * sheet.rows), part: i + 1, of }));
  });
  return { sheet, perSheet, skip, labels, sheets: labels.length ? Math.ceil((labels.length + skip) / perSheet) : 0 };
}

function countPrint(qsos, event, options = {}) {
  const { rows, notFound } = pickContacts(qsos, options);
  const plan = planLabels(rows, event, options);
  return { contacts: rows.length, stations: new Set(rows.map((q) => q.call)).size, labels: plan.labels.length, sheets: plan.sheets, perSheet: plan.perSheet, notFound };
}

const NOTHING = 'No contacts match, so there is nothing to print.';

// options: sheet, start (first unused label), closing, nudgeX and nudgeY (inches,
// for a printer that feeds crooked), outlines (for a test on plain paper).
function buildLabels({ qsos, event, options = {} }) {
  const { rows } = pickContacts(qsos, options);
  if (!rows.length) throw new Error(NOTHING);
  const { sheet, perSheet, skip, labels, sheets } = planLabels(rows, event, options);
  const closing = (CLOSINGS.find((c) => c.id === options.closing) || CLOSINGS[0]).text;
  const nudgeX = clamp(options.nudgeX, -0.25, 0.25);
  const nudgeY = clamp(options.nudgeY, -0.25, 0.25);
  // The everyday log's name means nothing to the other station.
  const eventName = eventIdFor(event) === GENERAL_ID ? '' : rulesFor(event).name;
  const inch = (n) => `${Number(n.toFixed(4))}in`;

  const label = (l, slot) => {
    const x = sheet.left + nudgeX + (slot % sheet.across) * sheet.pitchX;
    const y = sheet.top + nudgeY + Math.floor(slot / sheet.across) * sheet.pitchY;
    const rst = l.qsos.some((q) => q.rst_sent);
    return `<div class="label" style="left:${inch(x)};top:${inch(y)}">
<div class="to"><span>To <b>${esc(l.call)}</b></span>${l.of > 1 ? `<span>${l.part} of ${l.of}</span>` : ''}</div>
<table><tr><th>Date</th><th>UTC</th><th>Band</th><th>Mode</th>${rst ? '<th>RST</th>' : ''}</tr>
${l.qsos.map((q) => `<tr><td>${day(q)}</td><td>${time(q)}</td><td>${esc(q.band)}</td><td>${esc(q.mode)}</td>${rst ? `<td>${esc(q.rst_sent)}</td>` : ''}</tr>`).join('\n')}</table>
<div class="from"><span class="who"><b>${esc(l.from)}</b> ${esc(eventName)}</span><span>${closing}</span></div>
</div>`;
  };
  const pages = Array.from({ length: sheets }, (_, p) => {
    const first = p * perSheet;
    const here = labels.map((l, i) => [l, i + skip]).filter(([, slot]) => slot >= first && slot < first + perSheet);
    return `<section>${here.map(([l, slot]) => label(l, slot - first)).join('\n')}</section>`;
  });

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(event.call)} QSL labels</title>
<style>
  @page { size: 8.5in 11in; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #000; font: ${sheet.pt}pt/1.2 Arial, "Helvetica Neue", Helvetica, sans-serif; }
  section { position: relative; width: 8.5in; height: 11in; overflow: hidden; break-after: page; }
  section:last-child { break-after: auto; }
  .label { position: absolute; width: ${inch(sheet.width)}; height: ${inch(sheet.height)}; padding: 0.07in 0.14in; overflow: hidden; display: flex; flex-direction: column; justify-content: space-between;${options.outlines ? ' outline: 0.5pt dashed #777; outline-offset: -0.5pt;' : ''} }
  .to, .from { display: flex; justify-content: space-between; align-items: baseline; gap: 0.08in; white-space: nowrap; }
  .to b { font-size: 1.45em; line-height: 1; }
  .who { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  table { width: 100%; border-collapse: collapse; } td, th { padding: 0; text-align: left; white-space: nowrap; }
  th { font-size: 0.87em; border-bottom: 0.5pt solid #000; }
</style></head><body>
${pages.join('\n')}
</body></html>`;
}

function reportPage({ event, title, rows, head, body, note = '' }) {
  const name = rulesFor(event).name;
  const bands = BAND_IDS.filter((b) => rows.some((q) => q.band === b)).map((b) => `${b}: ${rows.filter((q) => q.band === b).length}`);
  const stations = new Set(rows.map((q) => q.call)).size;
  const first = day(rows[0]);
  const last = day(rows[rows.length - 1]);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(event.call)} ${esc(name)} ${esc(title)}</title>
<style>
  @page { size: 11in 8.5in; margin: 0.5in 0.5in 0.6in; }
  body { margin: 0; color: #000; font: 9pt/1.35 Arial, "Helvetica Neue", Helvetica, sans-serif; }
  h1 { font-size: 16pt; margin: 0 0 2pt; } p { margin: 0 0 4pt; }
  table { width: 100%; border-collapse: collapse; margin-top: 8pt; }
  th, td { border-bottom: 0.5pt solid #999; padding: 2.5pt 5pt; text-align: left; vertical-align: top; overflow-wrap: break-word; }
  th { border-bottom: 1.5pt solid #000; white-space: nowrap; } td.k { white-space: nowrap; } td.n, th.n { text-align: right; }
  tr { break-inside: avoid; } td.box { font-size: 12pt; line-height: 1; }
</style></head><body>
<h1>${esc([event.call, name].filter(Boolean).join(' · '))}: ${esc(title)}</h1>
<p>${plural(rows.length, 'contact')} with ${plural(stations, 'station')}, ${first === last ? first : `${first} to ${last}`} (UTC). ${esc(bands.join(', '))}.</p>
${note ? `<p>${esc(note)}</p>` : ''}
<table><thead><tr>${head}</tr></thead><tbody>
${body}
</tbody></table>
</body></html>`;
}

const td = (v, cls = '') => `<td${cls ? ` class="${cls}"` : ''}>${esc(v)}</td>`;

function buildContactReport({ qsos, event, options = {} }) {
  const { rows } = pickContacts(qsos, options);
  if (!rows.length) throw new Error(NOTHING);
  const contest = rulesFor(event).scoring !== 'none';
  const cols = [
    ['Date', (q) => td(day(q), 'k')], ['UTC', (q) => td(time(q), 'k')], ['Call', (q) => `<td class="k"><b>${esc(q.call)}</b></td>`],
    ['Band', (q) => td(q.band, 'k')], ['Mode', (q) => td(q.mode, 'k')],
    ...(contest
      ? [['Class', (q) => td(q.class, 'k')], ['Section', (q) => td(q.section, 'k')]]
      : [['Sent', (q) => td(q.rst_sent, 'k')], ['Rcvd', (q) => td(q.rst_rcvd, 'k')], ['Name', (q) => td(q.name)], ['City', (q) => td(q.qth)], ['State', (q) => td(q.state)], ...(isPota(event) ? [['Their park', (q) => td(q.their_parks.replace(/,/g, ' '), 'k')]] : [])]),
    ['Operator', (q) => td(q.operator, 'k')],
    ...(contest ? [['Station', (q) => td(q.station_name)]] : [['Notes', (q) => td(q.notes)]]),
  ];
  return reportPage({
    event, rows, title: 'contact report',
    head: cols.map(([h]) => `<th>${h}</th>`).join(''),
    body: rows.map((q) => `<tr>${cols.map(([, cell]) => cell(q)).join('')}</tr>`).join('\n'),
  });
}

// One line per station with a box to tick when its card goes out.
function buildCardList({ qsos, event, options = {} }) {
  const { rows } = pickContacts(qsos, options);
  if (!rows.length) throw new Error(NOTHING);
  const contest = rulesFor(event).scoring !== 'none';
  const twoCalls = new Set(rows.map((q) => ourCall(q, event))).size > 1;
  // Details may have been typed on only one of the contacts; the newest wins.
  const latest = (card, field) => (card.qsos.findLast((q) => q[field]) || {})[field] || '';
  const notes = (card) => [...new Set(card.qsos.map((q) => q.notes).filter(Boolean))].join('; ');
  const where = contest ? [['Section', (c) => td(latest(c, 'section'), 'k')]]
    : [['Name', (c) => td(latest(c, 'name'))], ['City', (c) => td(latest(c, 'qth'))], ['State', (c) => td(latest(c, 'state'))]];
  const cols = [
    ['Sent', () => '<td class="box">☐</td>'], ['Got theirs', () => '<td class="box">☐</td>'],
    ['Call', (c) => `<td class="k"><b>${esc(c.call)}</b></td>`],
    ...(twoCalls ? [['Worked', (c) => td(c.from, 'k')]] : []),
    ...where,
    ['Contacts', (c) => td(c.qsos.map((q) => `${day(q)} ${time(q)} ${q.band} ${q.mode}`).join('; '))],
    ...(contest ? [] : [['Notes', (c) => td(notes(c))]]),
  ];
  return reportPage({
    event, rows, title: 'QSL card list',
    note: 'Mailing addresses are not in the log. Look them up by callsign before sending.',
    head: cols.map(([h]) => `<th>${h}</th>`).join(''),
    body: byStation(rows, event).map((c) => `<tr>${cols.map(([, cell]) => cell(c)).join('')}</tr>`).join('\n'),
  });
}

module.exports = { LABEL_SHEETS, CLOSINGS, pickContacts, planLabels, countPrint, buildLabels, buildContactReport, buildCardList };
