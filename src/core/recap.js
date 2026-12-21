'use strict';

// The club recap: a Markdown post for w4trc.org about a finished event, laid
// out like the site's "2026 Field Day Recap". It uses callsigns only, never
// operator names, proof notes or details of the people worked, because the
// post is public.
//
// Only contests with a scoring rule get the score and bonus parts, so an
// event without one still gets contacts, bands, busiest hour and operators.

const { buildStats } = require('./stats');
const { rulesFor } = require('./rules');
const { SECTIONS } = require('./sections');
const { bestHour } = require('./operator-stats');
const { findDupes } = require('./scoring');

const HOUR = 60 * 60 * 1000;
const MODE_NAMES = { CW: 'CW', DG: 'Digital', PH: 'Phone' };
const MAP_FILE = 'sections-map.svg';

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const num = (n) => n.toLocaleString('en-US');
// Setup text is typed by hand, so keep it from breaking a table or becoming markup.
const md = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().replace(/([\\`*_[\]<>|])/g, '\\$1');
const band = (b) => String(b).replace(/m$/, 'M');
// "Message handling (10 each, up to 10)" reads better without the scoring hint.
const shortLabel = (s) => s.replace(/\s*\([^()]*\)$/, '');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

function clock(timeZone) {
  const parts = (ms) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms).map((p) => [p.type, p.value]));
  const f = (opts) => (ms) => new Intl.DateTimeFormat('en-US', { timeZone, ...opts }).format(ms).replace(/\u202f/g, ' ');
  return {
    iso: (ms) => { const p = parts(ms); return `${p.year}-${p.month}-${p.day}`; },
    day: f({ year: 'numeric', month: 'long', day: 'numeric' }),
    weekday: f({ weekday: 'long' }),
    time: f({ hour: 'numeric', minute: '2-digit' }),
    timeZoned: f({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }),
  };
}

// timeZone defaults to the computer's own, which is the club's.
function buildRecap({ qsos, event, claims = {}, operators = [], timeZone }) {
  const rules = rulesFor(event);
  const stats = buildStats(qsos, event, claims, Date.now(), { roster: operators });
  const sc = stats.score;
  const total = stats.operatorStats.total;
  if (!total) throw new Error('There are no contacts in this log yet, so there is nothing to recap.');

  const scored = rules.scoring === 'power' || rules.scoring === 'objectives';
  const t = clock(timeZone);
  const live = qsos.filter((q) => !q.deleted);
  const dupes = scored ? findDupes(live) : new Set(); // only contests have dupes
  const ts = live.filter((q) => !dupes.has(q.id)).map((q) => q.ts_epoch).sort((a, b) => a - b);
  const first = ts[0];
  const last = ts[ts.length - 1];
  const oneDay = t.iso(first) === t.iso(last);
  const when = (ms) => `${t.timeZoned(ms)}${oneDay ? '' : ` on ${t.weekday(ms)}`}`;

  // A special event carries its own name; a contest's comes from its rules.
  const name = (!scored && String(event.name || '').trim()) || rules.name;
  const shortName = name.replace(/^ARRL /, '');
  const year = (scored && event.year) || t.iso(first).slice(0, 4);
  const withYear = (s) => (s.includes(String(year)) ? s : `${s} ${year}`);
  const title = shortName.includes(String(year)) ? `${shortName} Recap` : `${year} ${shortName} Recap`;
  const who = event.club || event.call || 'The club';

  const bands = Object.entries(stats.matrix).map(([b, m]) => ({ b, m, n: m.CW + m.DG + m.PH })).filter((r) => r.n);
  const modes = ['CW', 'DG', 'PH'].map((g) => ({ g, n: bands.reduce((sum, r) => sum + r.m[g], 0) })).filter((m) => m.n);
  const ops = stats.operatorStats.operators.filter((o) => o.call && o.qsos);
  const known = new Set(SECTIONS.map((s) => s.code));
  const sections = stats.sectionsWorked.filter((s) => known.has(s));
  // Special events log states, provinces or countries instead of sections.
  const states = Object.entries(stats.states || {}).filter(([s, n]) => s && n).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const best = bestHour(ts);

  const summary = `${who} made ${plural(total, 'contact')}${sections.length ? ` in ${plural(sections.length, 'ARRL section')}` : ''} during ${withYear(name)}.`;

  const numbers = [];
  if (event.class) numbers.push(['Class', md(event.class)]);
  if (ops.length) numbers.push(['Operators on the air', ops.length]);
  numbers.push(['Total contacts', num(total)]);
  for (const m of [...modes].reverse()) numbers.push([`${MODE_NAMES[m.g]} contacts`, num(m.n)]);
  if (sections.length) numbers.push(['ARRL sections worked', `${sections.length} of ${SECTIONS.length}`]);
  if (states.length) numbers.push(['States, provinces and countries', states.length]);
  numbers.push(['Bands active', bands.map((r) => band(r.b)).join(', ')]);
  numbers.push(['Busiest hour', `${plural(best.count, 'contact')}, from ${when(best.from)}`]);
  if (scored) {
    numbers.push(['Contact points', num(sc.qsoPoints)]);
    numbers.push(rules.scoring === 'power' ? ['Power multiplier', `${sc.multiplier}× (${sc.powerLabel})`] : ['Objective multiplier', `${sc.multiplier}×`]);
    if (sc.bonus) numbers.push(['Bonus points', num(sc.bonus)]);
    if (sc.gotaBonus) numbers.push(['GOTA bonus', num(sc.gotaBonus)]);
    numbers.push(['**Claimed score**', `**${num(sc.total)}**`]);
  }

  const parts = [
    `## ${md(event.call || who)} at ${md(withYear(shortName))}`,
    `_${oneDay ? t.day(first) : `${t.day(first)} to ${t.day(last)}`}_`,
    md(summary),
    '**By the numbers**',
    table(['Metric', 'Result'], numbers),
  ];

  if (scored && rules.scoring === 'power' && sc.bonusLines.length) {
    parts.push('**Bonus point breakdown**', table(['Bonus', 'Points'], [...sc.bonusLines.map((b) => [shortLabel(b.label), num(b.points)]), ['**Total bonuses**', `**${num(sc.bonus)}**`]]));
  }
  if (scored && rules.scoring === 'objectives' && sc.objectiveLines.length) {
    parts.push('**Objectives completed**', table(['Objective', 'Multiplier'], sc.objectiveLines.map((o) => [shortLabel(o.label), o.om])));
  }

  parts.push('**How it went**');
  if (total === 1) parts.push(`The one contact went in the log at ${when(first)}.`);
  else parts.push(`The first contact went in the log at ${when(first)} and the last at ${when(last)}. The busiest hour ran from ${t.time(best.from)} to ${when(best.from + HOUR)}, with ${plural(best.count, 'contact')}.`);
  parts.push('<!-- Add the story here: weather, visitors, antennas, first-time operators, photos. -->');

  parts.push('**Band breakdown**', table(['Band', ...modes.map((m) => MODE_NAMES[m.g]), 'Total'], bands.map((r) => [band(r.b), ...modes.map((m) => (r.m[m.g] ? num(r.m[m.g]) : '—')), num(r.n)])));

  if (sections.length) {
    parts.push('**Sections worked**', `![Map of the ${plural(sections.length, 'ARRL section')} worked](${MAP_FILE})`, sections.join(', '));
  }
  if (states.length) {
    parts.push('**Where they were**', states.map(([s, n]) => `${md(s)} (${num(n)})`).join(', '));
  }
  if (ops.length) {
    parts.push('**Operator roll call**', 'Thanks to everyone who sat in the chair:', ops.map((o) => `- ${md(o.call)}: ${plural(o.qsos, 'contact')}`).join('\n'));
  }
  if (scored) parts.push(`The score is the club's claimed score, before ${rules.scoring === 'power' ? 'the ARRL' : 'the Winter Field Day Association'} checks the logs.`);

  const topic = shortName.toLowerCase().replace(String(year), '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'event';
  const slug = `${year}-${topic}-recap`;
  // JSON strings are valid YAML strings, so any club name is safe here.
  const front = [
    '---',
    `title: ${JSON.stringify(title)}`,
    `date: ${JSON.stringify(t.iso(first))}`,
    ...(event.call ? [`author: ${JSON.stringify(event.call)}`] : []),
    `summary: ${JSON.stringify(summary)}`,
    `tags: ${JSON.stringify(['event-recap', scored ? topic : 'special-event']).replace(',', ', ')}`,
    'draft: true',
    '---',
  ].join('\n');

  const warnings = [];
  const noOp = total - ops.reduce((n, o) => n + o.qsos, 0);
  if (noOp) warnings.push(`${plural(noOp, 'contact has', 'contacts have')} no operator, so the roll call leaves ${noOp === 1 ? 'it' : 'them'} out.`);
  if (!event.call) warnings.push('No club call set in Setup.');
  return { markdown: `${front}\n\n${parts.join('\n\n')}\n`, slug, sections, mapFile: sections.length ? MAP_FILE : null, warnings };
}

module.exports = { buildRecap };
