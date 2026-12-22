'use strict';

// The log check run before submitting: contacts that look like typing mistakes.
// It only points; nothing is changed. A real station can look odd, so each
// finding can be marked as right and then stays quiet on every station.

const crypto = require('node:crypto');
const { BAND_PLAN } = require('./bandplan');
const { rulesFor, contestWindow } = require('./rules');
const { DIVISIONS, DX } = require('./sections');

const CANADIAN = new Set(DIVISIONS.find((d) => d.name === 'Canada').sections.map(([code]) => code));

// US calls: 1x1 to 1x3 start with K, N or W; 2x1 and 2x2 with AA-AL, K, N or W;
// 2x3 only with K or W.
const US_START = /^(?:[KNW]|A[A-L])/;
const US_CALL = /^(?:[KNW]\d[A-Z]{1,3}|(?:A[A-L]|[KNW][A-Z])\d[A-Z]{1,2}|[KW][A-Z]\d[A-Z]{3})$/;
const CA_START = /^(?:V[A-GOXY]|C[F-KYZ]|X[J-O])/;
const CA_CALL = /^[VCX][A-Z]\d[A-Z]{1,4}$/;
const MX_START = /^(?:X[A-I]|4[A-C]|6[D-J])/;
// Anywhere else: a prefix, the number, then letters. Few countries have a
// one-letter prefix or leave out the number, so E4ABC is more likely a KE4ABC
// that lost its K.
const DX_CALL = /^(?:[A-Z]{2}|[BFGIMR]|[A-Z]\d|\d[A-Z]{1,2})\d{1,4}[A-Z]{1,4}$/;
const DX_NO_NUMBER = /^(?:C[56]|D[46]|J[3678]|T[268]|V[234578]|Z2)[A-Z]{1,4}$/;

const MANY_TRANSMITTERS = 20; // 22A is far more often a 2A typed twice

// 'us', 'ca', 'mx' or 'dx', or null when it isn't shaped like any callsign.
function callKind(call) {
  if (US_START.test(call)) return US_CALL.test(call) ? 'us' : null;
  if (CA_START.test(call)) return CA_CALL.test(call) ? 'ca' : null;
  if (!DX_CALL.test(call) && !DX_NO_NUMBER.test(call)) return null;
  return MX_START.test(call) ? 'mx' : 'dx';
}

// The callsign without /P, /M, /4 or VE3/ around it.
function splitCall(call) {
  const parts = String(call).split('/');
  const base = parts.filter((p) => callKind(p)).sort((a, b) => b.length - a.length)[0];
  return { base: base || call, kind: base ? callKind(base) : null, portable: parts.length > 1 };
}

// One letter wrong, missing, extra, or two neighbours swapped.
function nearlySame(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  if (a.length !== b.length) return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function groupBy(list, key) {
  const out = new Map();
  for (const x of list) {
    const k = key(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(x);
  }
  return out;
}

const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const oneOf = (n, one, many) => (n === 1 ? one : many);

// Why the section can't go with the callsign, or ''.
function wrongPlace({ kind, portable }, section) {
  if (portable || !kind) return '';
  const canadian = CANADIAN.has(section);
  const abroad = section === DX || section === 'MX';
  if (kind === 'us' && (canadian || abroad)) return `is a US call, but the section is ${section}`;
  if (kind === 'ca' && !canadian) return `is a Canadian call, but the section is ${section}`;
  if (kind === 'mx' && !abroad) return `is a Mexican call, but the section is ${section}`;
  if (kind === 'dx' && section !== DX) return `is a call from outside the US and Canada, but the section is ${section}`;
  return '';
}

// KG4 with two letters is Guantanamo Bay, which sends DX.
const isGuantanamo = (base) => /^KG4[A-Z]{2}$/.test(base);

// qsos: the current event's contacts. event: its settings. accepted: finding key
// -> anything truthy, for the ones someone marked as right.
// Returns { open, accepted }: findings { key, kind, field, title, text, ids }.
function checkLog(qsos, event = {}, accepted = {}) {
  const rules = rulesFor(event);
  if (rules.scoring === 'none') return { contacts: 0, open: [], accepted: [] };
  const live = qsos.filter((q) => !q.deleted).sort((a, b) => a.ts_epoch - b.ts_epoch || (a.id < b.id ? -1 : 1));
  const found = [];
  const add = (kind, field, about, title, text, list) => found.push({ key: `${kind}|${about}`, kind, field, title, text, ids: list.map((q) => q.id) });

  const stations = [...groupBy(live, (q) => splitCall(q.call).base)].map(([base, list]) => ({ base, list, ...splitCall(base) }));
  const ours = new Set([event.call, event.gotaCall].filter(Boolean).map((c) => splitCall(c).base));

  for (const { base, list, kind } of stations) {
    if (ours.has(base)) add('own', 'call', base, base, 'is our own callsign.', list);
    else if (!kind) add('call', 'call', base, base, "doesn't look like a complete callsign. A letter or number may be missing, extra or wrong.", list);

    // Two different answers from one station: most likely one of them is a typo.
    for (const [field, label] of [['section', 'sections'], ['class', 'classes']]) {
      const by = [...groupBy(list, (q) => q[field])].sort((a, b) => b[1].length - a[1].length);
      if (by.length < 2) continue;
      add(field, field, `${base}|${by.map(([v]) => v).sort().join(',')}`, base,
        `is logged with ${by.length} different ${label}: ${by.map(([v, l]) => `${v} ${times(l.length)}`).join(', ')}.`, list);
    }

    for (const [section, inSection] of groupBy(list.filter((q) => wrongPlace(splitCall(q.call), q.section)), (q) => q.section)) {
      if (section === DX && isGuantanamo(base)) continue;
      add('place', 'section', `${base}|${section}`, base, `${wrongPlace(splitCall(inSection[0].call), section)}.`, inSection);
    }

    for (const [cls, inClass] of groupBy(list.filter((q) => parseInt(q.class, 10) > MANY_TRANSMITTERS), (q) => q.class)) {
      add('transmitters', 'class', `${base}|${cls}`, base, `is logged as ${cls}. Very few entries have that many transmitters.`, inClass);
    }
  }

  // Almost the same call with the same exchange: probably one station, copied wrong once.
  for (const [exchange, group] of groupBy(live, (q) => `${q.class} ${q.section}`)) {
    const calls = [...groupBy(group, (q) => splitCall(q.call).base)].filter(([c]) => c.length > 3);
    for (let i = 0; i < calls.length; i += 1) {
      for (let j = i + 1; j < calls.length; j += 1) {
        const pair = [calls[i], calls[j]];
        if (!nearlySame(pair[0][0], pair[1][0])) continue;
        const names = pair.map(([c]) => c).sort();
        add('similar', 'call', `${names.join(',')}|${exchange}`, names.join(' and '), `are almost the same and both sent ${exchange}. They may be one station.`, [...pair[0][1], ...pair[1][1]]);
      }
    }
  }

  // The frequency goes into the Cabrillo file, so it has to match the band.
  const offBand = live.filter((q) => {
    const plan = BAND_PLAN[q.band];
    return q.freq_khz && plan && (q.freq_khz < plan[0].lo || q.freq_khz > plan[plan.length - 1].hi);
  });
  for (const q of offBand) add('freq', 'freq', `${q.id}|${q.band}|${q.freq_khz}`, q.call, `is logged on ${q.band}, but at ${q.freq_khz} kHz.`, [q]);

  const win = contestWindow(event);
  if (win) {
    const hhmm = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')}z`;
    for (const [side, list, text] of [
      ['before', live.filter((q) => q.ts_epoch < win.start), `before ${rules.name} started (${hhmm(win.start)}). Delete test contacts.`],
      ['after', live.filter((q) => q.ts_epoch >= win.end), `after ${rules.name} ended (${hhmm(win.end)}).`],
    ]) {
      if (!list.length) continue;
      const about = crypto.createHash('sha1').update(list.map((q) => `${q.id}${q.ts_epoch}`).join()).digest('hex').slice(0, 16);
      add('time', 'call', `${side}|${about}`, `${list.length} ${oneOf(list.length, 'contact', 'contacts')}`, `${oneOf(list.length, 'was', 'were')} logged ${text} If the time is wrong, that computer's clock was off.`, list);
    }
  }

  return { contacts: live.length, open: found.filter((f) => !accepted[f.key]), accepted: found.filter((f) => accepted[f.key]) };
}

module.exports = { checkLog, callKind, splitCall, nearlySame };
