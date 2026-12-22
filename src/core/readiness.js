'use strict';

// The Ready check: is every station set up for the event? Takes the picture the
// admin dashboard already gathers (every station's status, see summarize() in
// src/net/admin-server.js) and turns it into one row of checks per station and
// one list of things to fix. Pure, so it can be tested without a network.
//
// Each check is { state, text, fix, page }:
//   state  ok       fine
//          warn     worth a look, but the event can start like this
//          bad      fix it before the event
//          unknown  can't tell (the station is off, or its version is too old to say)
//   fix    the sentence for the to-do list; page is the Setup page that fixes it

const { EVENT_CHOICES, isPublic } = require('./rules');
const { compareVersions } = require('../main/update-check');

const DAY = 24 * 60 * 60 * 1000;
const NEXT_EVENT_DAYS = 45;
const CLOCK_LIMIT_MS = 60000;
const CHECKS = [
  { id: 'on', label: 'On' },
  { id: 'version', label: 'Version' },
  { id: 'sync', label: 'Synced' },
  { id: 'event', label: 'Event' },
  { id: 'password', label: 'Password' },
  { id: 'radio', label: 'Radio' },
  { id: 'dashboard', label: 'Dashboard' },
];

const ok = (text) => ({ state: 'ok', text });
const warn = (text, fix, page) => ({ state: 'warn', text, fix, page });
const bad = (text, fix, page) => ({ state: 'bad', text, fix, page });
const unknown = (text = '?') => ({ state: 'unknown', text });

const nameOf = (s) => (s.station && s.station.name) || `Unnamed station ${String(s.id || '').slice(0, 4)}`;
const andList = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

function eventLabel(ev) {
  if (!ev) return '';
  const choice = EVENT_CHOICES.find((c) => c.contest === ev.contest && c.year === ev.year);
  if (ev.contest === 'GENERAL') return `${ev.name || 'General log'}, ${ev.call || 'no callsign'}`;
  const what = choice ? choice.label.replace(/ \(.*\)$/, '') : `${ev.contest} ${ev.year}`;
  return `${what}, ${[ev.call, ev.class, ev.section].filter(Boolean).join(' ') || 'no callsign'}`;
}

// Is the event itself the one coming up? Dates are the UTC day it starts.
function eventProblem(ev, now) {
  const times = EVENT_CHOICES.filter((c) => c.starts).map((c) => ({ ...c, start: Date.parse(`${c.starts}T00:00:00Z`) }));
  const isThis = (c) => c.contest === ev.contest && c.year === ev.year;
  const when = (c) => new Date(c.start).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const name = (c) => c.label.replace(/ \(.*\)$/, '');
  const next = times.filter((c) => now < c.start + 2 * DAY).sort((a, b) => a.start - b.start)[0];
  if (next && !isThis(next) && next.start - now < NEXT_EVENT_DAYS * DAY) {
    return `${name(next)} is next (${when(next)}), but the stations are set to ${eventLabel(ev)}.`;
  }
  const mine = EVENT_CHOICES.find(isThis);
  const over = mine && (mine.starts ? now >= Date.parse(`${mine.starts}T00:00:00Z`) + 3 * DAY : mine.year < new Date(now).getUTCFullYear() || next?.year > mine.year);
  return over ? `${name(mine)} is already over. Pick the next event.` : null;
}

function checkVersion(s, latest) {
  const v = s.app && s.app.version;
  if (!v) return unknown();
  if (compareVersions(v, latest) >= 0) return ok(v);
  const waiting = s.app.updateReady && compareVersions(s.app.updateReady, latest) >= 0;
  return bad(v, waiting ? `Version ${latest} is downloaded. Restart the logger to install it.` : `On version ${v}. Update to ${latest}.`, 'updates');
}

function checkSync(s, others) {
  if (s.keySet === false) return bad('No event key', 'No event key, so it can\'t sync. Set the same one as the other stations.', 'network');
  if (s.behind > 0) return warn(`${s.behind} behind`, 'Still catching up with contacts or settings from other stations.');
  const seen = new Map(((s.sync && s.sync.peers) || []).map((p) => [p.id, p]));
  const deaf = others.filter((o) => !(seen.get(o.id) || {}).online).map(nameOf);
  if (deaf.length) return warn('Partly', `Can't reach ${andList(deaf)} directly. Check the wifi and firewall.`, 'network');
  const skews = others.map((o) => seen.get(o.id).clockSkewMs).filter((x) => x != null && Math.abs(x) > CLOCK_LIMIT_MS);
  // Off from most of the others: then this is the station whose clock is wrong.
  // With only two stations either could be, so both are listed.
  if (skews.length && skews.length * 2 > others.length) return warn('Clock off', `The clock is ${Math.round(Math.min(...skews.map(Math.abs)) / 1000)} s or more off from the others. Set it to update automatically.`);
  if (!others.length) return warn('Alone', 'No other stations found. They need the same event key and wifi.', 'network');
  return ok('Yes');
}

function checkEvent(s, ref) {
  const ev = s.event;
  if (!ev) return unknown();
  const general = ev.contest === 'GENERAL';
  const same = ev.id === ref.id && ev.call === ref.call && (general || (ev.class === ref.class && ev.section === ref.section));
  if (!same) return bad('Different', `Set to ${eventLabel(ev)}.`, 'event');
  const missing = general ? (ev.call ? [] : ['callsign']) : [['callsign', ev.call], ['class', ev.class], ['section', ev.section]].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) return bad('Incomplete', `No ${andList(missing)} in the event setup.`, 'event');
  return ok(general ? ev.name || 'General' : ev.id);
}

function checkPassword(s) {
  if (typeof s.passwordSet !== 'boolean') return unknown();
  return s.passwordSet ? ok('Set') : bad('None', 'No settings password, so anyone can change the setup.', 'password');
}

function checkRadio(s, full) {
  if (!s.rig) return unknown();
  if (!s.rig.enabled) return warn('Not set up', 'No radio set up. Fine if the operators set band and mode by hand.', 'radio');
  if (s.rig.connected) return ok(s.rig.freqKhz ? `${Math.round(s.rig.freqKhz)} kHz` : 'Connected');
  return bad('Not connected', `Can't reach the radio${full && s.rig.error ? ` (${s.rig.error})` : ''}. Check that it is on, the USB cable and the port.`, 'radio');
}

function checkDashboard(s, full, someoneUploads) {
  if (s.event && !isPublic({ ...s.event, special: s.event.id })) return ok('Not used');
  const up = s.upload;
  if (!up) return unknown();
  if (!up.configured) return warn('Not set up', 'The public dashboard address and secret aren\'t set.', 'dashboard');
  if (up.state === 'ok') return ok('Connected');
  if (up.state !== 'error') return warn('Waiting', 'Hasn\'t reached the public dashboard yet.');
  const why = `Can't reach the public dashboard${full && up.lastError ? ` (${up.lastError})` : ''}.`;
  // One station with internet is enough: it uploads everyone's contacts.
  return someoneUploads ? warn('No', `${why} Another station can, and it uploads for everyone.`) : bad('No', `${why} Check the internet connection.`, 'dashboard');
}

// status: summarize()'s result. known: stations heard in earlier runs,
// { id: { name, lastSeen, removedAt } }, so one that is off doesn't just vanish.
// full: include error details, for unlocked settings only. foreignKeys: how many
// other loggers nearby use a different event key. silent: manual peers that
// never answered, [{ address, error }].
function buildReadiness({ status, known = {}, now = Date.now(), full = true, foreignKeys = 0, silent = [] }) {
  const self = status.stations.find((s) => s.self);
  const removed = (id, lastSeen) => { const at = known[id] && known[id].removedAt; return Boolean(at && (lastSeen || 0) <= at); };
  const stations = status.stations.filter((s) => s.reachable || !removed(s.id, s.lastSeen));
  const have = new Set(status.stations.map((s) => s.id));
  for (const [id, k] of Object.entries(known)) {
    if (!have.has(id) && !removed(id, k.lastSeen)) stations.push({ id, reachable: false, statusError: 'Offline', station: { name: k.name }, lastSeen: k.lastSeen });
  }

  const on = stations.filter((s) => s.reachable);
  const versions = on.flatMap((s) => [s.app && s.app.version, s.app && s.app.latest]).filter(Boolean);
  const latest = versions.reduce((m, v) => (compareVersions(v, m) > 0 ? v : m), versions[0] || '');
  const someoneUploads = on.some((s) => s.upload && s.upload.state === 'ok');

  const rows = stations.map((s) => {
    const row = { id: s.id, name: nameOf(s), self: Boolean(s.self), operator: (s.station && s.station.operator) || '', on: s.reachable, lastSeen: s.lastSeen || null };
    if (!s.reachable) {
      const off = s.statusError === 'Offline';
      row.checks = Object.fromEntries(CHECKS.map((c) => [c.id, unknown('—')]));
      row.checks.on = bad(off ? 'Off' : 'No answer', off ? 'Off, or not on the wifi. Remove it above if it isn\'t coming.' : 'Not answering this station. Check the wifi and firewall.');
      return row;
    }
    row.checks = {
      on: ok('On'),
      version: checkVersion(s, latest),
      sync: checkSync(s, on.filter((o) => o.id !== s.id)),
      event: checkEvent(s, self.event),
      password: checkPassword(s),
      radio: checkRadio(s, full),
      dashboard: checkDashboard(s, full, someoneUploads),
    };
    return row;
  }).sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name));

  // One line per problem, naming every station that has it.
  const todo = [];
  const wrongEvent = eventProblem(self.event, now);
  if (wrongEvent) todo.push({ state: 'warn', stations: [], text: wrongEvent, page: 'event' });
  if (!on.some((s) => s.app && s.app.latest)) todo.push({ state: 'warn', stations: [], text: 'No station has been able to ask GitHub for the newest version yet. Connect one to the internet and check again.' });
  if (foreignKeys) todo.push({ state: 'warn', stations: [], text: `${foreignKeys === 1 ? 'A logger' : `${foreignKeys} loggers`} on this network ${foreignKeys === 1 ? 'uses' : 'use'} a different event key, so ${foreignKeys === 1 ? 'it isn\'t' : 'they aren\'t'} listed here. If ${foreignKeys === 1 ? 'it is' : 'they are'} yours, fix the key there.`, page: 'network' });
  for (const p of silent) todo.push({ state: 'warn', stations: [], text: `${full ? p.address : 'A station'} under Manual peers has not answered${full && p.error ? ` (${p.error})` : ''}.`, page: 'network' });
  const byProblem = new Map();
  for (const row of rows) {
    for (const { id } of CHECKS) {
      const c = row.checks[id];
      if (!c.fix) continue;
      const key = `${id}|${c.state}|${c.fix}`;
      if (!byProblem.has(key)) { const item = { state: c.state, check: id, stations: [], self: false, text: c.fix, page: c.page || null }; byProblem.set(key, item); todo.push(item); }
      const item = byProblem.get(key);
      item.stations.push(row.name);
      if (row.self) item.self = true;
    }
  }
  todo.sort((a, b) => Number(b.state === 'bad') - Number(a.state === 'bad'));

  const count = (state) => todo.filter((t) => t.state === state).length;
  return {
    at: now, checks: CHECKS, stations: rows, todo, latest,
    event: eventLabel(self.event),
    on: rows.filter((r) => r.on).length,
    bad: count('bad'), warn: count('warn'),
    state: count('bad') ? 'bad' : count('warn') ? 'warn' : 'ok',
  };
}

module.exports = { buildReadiness, eventLabel, CHECKS };
