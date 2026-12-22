'use strict';

// Parks on the Air (POTA). An activation is a log of its own, like a special
// event, that also knows which park(s) we are in. Checked 2026-12-22 against:
//   https://docs.pota.app/docs/rules.html
//   https://docs.pota.app/docs/activator_reference/ADIF_for_POTA_reference.html
//   https://docs.pota.app/docs/activator_reference/park_2_park.html
//   https://docs.pota.app/docs/activator_reference/submitting_logs.html

const CONTACTS_NEEDED = 10; // in one UTC day, from one park
const MAX_PARKS = 10;

// Prefixes from before POTA moved to country codes in 2024, still said on the air.
const OLD_PREFIX = { K: 'US', VE: 'CA' };

function isPota(ev) {
  return Boolean(ev) && ev.contest === 'GENERAL' && ev.type === 'pota';
}

// "us2169", "K-2169" and "2169" (with home 'US') all give "US-2169"; null if it
// can't be a park number.
function parsePark(text, home = 'US') {
  const t = String(text || '').trim().toUpperCase().replace(/[‐-―]/g, '-');
  if (/^\d{4,5}$/.test(t)) return `${home}-${t}`;
  const m = /^([A-Z0-9]{0,3}[A-Z]|[A-Z][A-Z0-9]{0,3}(?=-))-?(\d{4,5})$/.exec(t);
  return m ? `${OLD_PREFIX[m[1]] || m[1]}-${m[2]}` : null;
}

// Several parks in one box, split by spaces or commas, to a list without
// repeats. Throws an Error naming the first one that doesn't look right.
function parseParks(text, home = 'US') {
  const joined = String(text || '').toUpperCase().replace(/(^|[\s,;])([A-Z]{1,3})\s+(?=\d{4,5}\b)/g, '$1$2-');
  const out = [];
  for (const part of joined.split(/[\s,;+&/]+/).filter(Boolean)) {
    const park = parsePark(part, home);
    if (!park) throw new Error(`Park number should look like ${home}-2169, not ${part.slice(0, 20)}`);
    if (!out.includes(park)) out.push(park);
  }
  if (out.length > MAX_PARKS) throw new Error(`At most ${MAX_PARKS} parks`);
  return out;
}

// Contacts keep the other station's parks as "US-0008,US-1234".
function parkList(stored) {
  return String(stored || '').split(',').filter(Boolean);
}

// Numbers typed without a prefix are taken to be in the same country as our park.
function homePrefix(parks) {
  return parks && parks.length ? parks[0].split('-')[0] : 'US';
}

const utcDay = (q) => q.ts.slice(0, 10);

// Progress for each UTC day. POTA counts a station once per day, band, mode and
// park; repeats are harmless in the upload but don't count toward the ten.
function potaStats(qsos, now = Date.now()) {
  const seen = new Set();
  const repeats = [];
  const days = new Map();
  let p2p = 0;
  const sorted = qsos.filter((q) => !q.deleted).sort((a, b) => a.ts_epoch - b.ts_epoch || (a.id < b.id ? -1 : 1));
  for (const q of sorted) {
    const date = utcDay(q);
    if (!days.has(date)) days.set(date, { date, counted: 0, p2p: 0, repeats: 0 });
    const day = days.get(date);
    const theirs = parkList(q.their_parks);
    const keys = (theirs.length ? theirs : ['']).map((p) => [date, q.call, q.band, q.mode, p].join('|'));
    const fresh = keys.filter((k) => !seen.has(k));
    if (!fresh.length) { repeats.push(q.id); day.repeats += 1; continue; }
    fresh.forEach((k) => seen.add(k));
    day.counted += 1;
    if (theirs.length) { day.p2p += 1; p2p += 1; }
  }
  const today = new Date(now).toISOString().slice(0, 10);
  return {
    needed: CONTACTS_NEEDED, p2p, repeats,
    today: days.get(today) || { date: today, counted: 0, p2p: 0, repeats: 0 },
    days: [...days.values()],
  };
}

module.exports = { CONTACTS_NEEDED, isPota, parsePark, parseParks, parkList, homePrefix, potaStats };
