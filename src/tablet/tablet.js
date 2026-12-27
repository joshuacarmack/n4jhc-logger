'use strict';

// The tablet entry page. Every contact goes into this browser's storage first
// and leaves it only when a station has confirmed it, so nothing is lost while
// the wifi or a station is down. See src/net/tablet.js for the other side.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const F = Object.fromEntries([...document.querySelectorAll('[data-f]')].map((el) => [el.dataset.f, el]));
const POLL_MS = 5000;
const TIMEOUT_MS = 4000;

// ---- what this browser remembers ---------------------------------------
const memory = {}; // stands in when the browser refuses to store anything
function load(key, fallback) {
  try { const v = localStorage.getItem(`n4jhc.${key}`); return v ? JSON.parse(v) : memory[key] ?? fallback; } catch { return memory[key] ?? fallback; }
}
function save(key, value) {
  memory[key] = value;
  try { localStorage.setItem(`n4jhc.${key}`, JSON.stringify(value)); } catch { /* full or private browsing: memory still has it */ }
}

// crypto.randomUUID only exists on https pages, and this is plain http.
function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const me = { id: '', name: '', operator: '', band: '20m', mode: 'SSB', role: 'main', ...load('tablet', {}) };
if (!me.id) { me.id = newId(); save('tablet', me); }
let code = load('code', '');
let st = load('state', null); // the last state a station sent, so the page works from it when none answers
let base = location.origin;
let online = false;
let clockOffset = 0;
let editing = null; // { id, queued } while a contact is being corrected
let changingWho = false;

// Contacts no station has confirmed yet: { id, at, eventId, tablet, edited, fields, error }.
const queue = () => load('queue', []);
function setQueue(list) { save('queue', list); render(); }
function unqueue(id) { setQueue(queue().filter((q) => q.id !== id)); }

// ---- talking to a station -----------------------------------------------
class Refused extends Error { constructor(r) { super(r.error); this.field = r.field; } } // trying again won't help
class NoCode extends Error {}

async function request(route, body, at = base) {
  const url = new URL(`/log/api/${route}`, at);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  const init = { headers: { authorization: `Bearer ${code}` }, signal: abort.signal, cache: 'no-store' };
  if (body) Object.assign(init, { method: 'POST', body: JSON.stringify(body), headers: { ...init.headers, 'content-type': 'application/json' } });
  let res; let out;
  try { res = await fetch(url, init); out = await res.json(); } finally { clearTimeout(timer); }
  if (res.status === 401) throw new NoCode(out.error);
  if (res.status === 422) throw new Refused(out);
  if (!out.ok) throw new Error(out.error);
  return out.value;
}

const stateRoute = () => `state?${new URLSearchParams(me)}`;

// The station in use, or else the first other one that answers.
async function anyStation() {
  try { return await request(stateRoute()); } catch (err) {
    if (err instanceof NoCode) throw err;
    const others = [...new Set([location.origin, ...(st?.hosts || [])])].filter((h) => h !== base);
    return Promise.any(others.map((h) => request(stateRoute(), null, h).then((v) => { base = h; return v; })));
  }
}

let polling = null;
function poll() {
  polling = polling || pollNow().finally(() => { polling = null; });
  return polling;
}

async function pollNow() {
  if (!code) return;
  try {
    const next = await anyStation();
    // Keep the other stations' addresses while this one can't hear them.
    const hosts = [...new Set([...next.hosts, base, ...(st?.hosts || [])])].slice(0, 12);
    clockOffset = next.clock - Date.now();
    const newEvent = !st || st.eventId !== next.eventId;
    st = { ...next, hosts };
    save('state', st);
    online = true;
    if (newEvent) fillChoices();
    render();
    await flush();
  } catch (err) {
    online = false;
    if (err instanceof NoCode) { askCode(err.message); return; }
    render();
  }
}

function askCode(why) {
  code = '';
  save('code', '');
  $('codeMsg').textContent = why || '';
  render();
  $('code').focus();
}

// Send one waiting contact. Returns what the station said, or null if none answered.
const inFlight = new Set();
async function send(entry) {
  if (inFlight.has(entry.id)) return null;
  inFlight.add(entry.id);
  try {
    const r = await request('log', { id: entry.id, tablet: entry.tablet, eventId: entry.eventId, age_ms: Date.now() - entry.at, ...entry.fields });
    // It had arrived before, only the answer got lost, and was corrected here since.
    if (r.existed && entry.edited) Object.assign(r, await request('update', { id: entry.id, tablet: entry.tablet, ...entry.fields }));
    if (st && !st.mine.some((q) => q.id === r.qso.id)) { st.mine.unshift({ ...r.qso, dupe: r.dupe }); st.qsos += 1; save('state', st); }
    unqueue(entry.id);
    return r;
  } catch (err) {
    if (err instanceof Refused) throw err;
    online = false;
    if (err instanceof NoCode) askCode(`${err.message}. Your contact is kept on this tablet`);
    return null;
  } finally { inFlight.delete(entry.id); }
}

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  let sent = 0;
  try {
    for (const entry of queue().filter((q) => !q.error).sort((a, b) => a.at - b.at)) {
      if (editing && editing.id === entry.id) continue;
      try {
        if (await send(entry)) sent++;
        else if (!inFlight.has(entry.id)) break;
      } catch (err) { setQueue(queue().map((q) => (q.id === entry.id ? { ...q, error: err.message } : q))); }
    }
  } finally { flushing = false; }
  if (sent && !editing && !F.call.value) setStatus(`${sent} waiting contact${sent === 1 ? ' is' : 's are'} in the log now`, 'good');
}

// ---- entry -----------------------------------------------------------------
const group = (mode) => (st.modes.find((m) => m.id === mode) || {}).group;
const usualRst = (mode) => (group(mode) === 'PH' ? '59' : ['FT8', 'FT4'].includes(mode) ? '' : '599');
const upper = (el) => el.value.toUpperCase().trim();
const shown = () => (st.general ? ['call', 'rst_sent', 'rst_rcvd', ...(st.pota ? ['their_parks'] : []), 'name', 'qth', 'state', 'notes'] : ['call', 'class', 'section']);

function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').className = `status ${kind}`;
}

function sectionMatches(text) {
  const t = text.trim().toUpperCase();
  if (!t) return [];
  const exact = st.sections.filter(([c, n]) => c === t || n.toUpperCase() === t);
  if (exact.length) return exact;
  const byCode = st.sections.filter(([c]) => c.startsWith(t));
  return [...byCode, ...st.sections.filter((s) => !byCode.includes(s) && s[1].toUpperCase().includes(t))];
}

// The same checks as the station, so a contact kept for later won't come back refused.
function readForm() {
  const bad = (field, text) => { throw Object.assign(new Error(text), { field }); };
  const v = Object.fromEntries(shown().map((k) => [k, F[k].value.trim()]));
  v.call = v.call.toUpperCase().replace(/\s+/g, '');
  if (!/^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9][A-Z0-9/]{1,13}[A-Z0-9]$/.test(v.call)) bad('call', v.call ? 'Callsign looks wrong' : 'Enter the callsign');
  if (!st.general) {
    v.class = v.class.toUpperCase();
    if (!new RegExp(`^[1-9][0-9]?[${st.classLetters}]$`).test(v.class)) bad('class', `Class should be ${st.classHelp}`);
    const hits = sectionMatches(v.section);
    if (hits.length !== 1) bad('section', v.section && hits.length ? 'Pick the section' : 'Unknown section');
    v.section = hits[0][0];
  }
  return { ...v, band: $('fBand').value, mode: $('fMode').value };
}

function clearForm() {
  stopCheck();
  for (const el of Object.values(F)) { el.value = ''; el.classList.remove('error', 'dupe'); }
  if (editing) {
    editing = null;
    $('fBand').value = me.band; $('fMode').value = me.mode;
  }
  fillRst();
  $('hints').innerHTML = '';
  render();
}

function fillRst() {
  for (const el of [F.rst_sent, F.rst_rcvd]) if (['', '59', '599'].includes(el.value)) el.value = usualRst($('fMode').value);
}

function describe(r) {
  const q = r.qso;
  const text = `Logged ${[q.call, q.class, q.section, q.name, q.state].filter(Boolean).join(' ')} on ${q.band} ${q.mode}`;
  if (r.dupe) return [`${text} (dupe, 0 points)`, 'warn'];
  if (r.banned) return [`${text} (${q.mode} is not allowed in ${st.contestName}: 0 points)`, 'warn'];
  return [text + (r.newSection ? ` · NEW SECTION ${q.section}` : ''), 'good'];
}

let submitting = false;
async function submit() {
  if (submitting) return;
  stopCheck();
  for (const el of Object.values(F)) el.classList.remove('error');
  let fields;
  try { fields = readForm(); } catch (err) { showError(err); return; }
  submitting = true;
  $('btnLog').disabled = true;
  try {
    if (editing && !editing.queued) {
      await request('update', { id: editing.id, tablet: me, ...fields });
      const { call } = fields;
      clearForm();
      setStatus(`Corrected ${call}`, 'good');
      poll();
      return;
    }
    const old = editing && queue().find((q) => q.id === editing.id);
    const entry = { id: old ? old.id : newId(), at: old ? old.at : Date.now(), eventId: st.eventId, tablet: old ? old.tablet : { ...me }, edited: Boolean(old), fields };
    setQueue([...queue().filter((q) => q.id !== entry.id), entry]);
    let r = null;
    try { if (online) r = await send(entry); } catch (err) {
      if (old) setQueue(queue().map((q) => (q.id === entry.id ? { ...q, error: err.message } : q)));
      else unqueue(entry.id);
      throw err;
    }
    clearForm();
    if (r) setStatus(...describe(r));
    else setStatus(`${fields.call} is saved on this tablet and goes to the log when a station answers`, 'warn');
    poll();
  } catch (err) {
    if (err instanceof Refused) poll(); // the log may have been switched to another event
    showError(err instanceof Refused || err.field ? err : new Error('No station answered, so the change was not made. Try again'));
  } finally {
    submitting = false;
    $('btnLog').disabled = false;
    if (code && !$('status').classList.contains('bad')) F.call.focus();
  }
}

function showError(err) {
  setStatus(err.message, 'bad');
  const el = F[err.field];
  if (el) { el.classList.add('error'); el.focus(); }
}

function startEdit(id) {
  const queued = queue().find((q) => q.id === id);
  const q = queued ? queued.fields : st.mine.find((x) => x.id === id);
  if (!q || inFlight.has(id)) return;
  clearForm();
  editing = { id, queued: Boolean(queued), call: q.call };
  for (const k of shown()) F[k].value = q[k] || '';
  $('fBand').value = q.band; $('fMode').value = q.mode;
  setStatus(queued && queued.error ? queued.error : `Correcting ${q.call}`, queued && queued.error ? 'bad' : 'warn');
  render();
  window.scrollTo(0, 0);
}

async function remove() {
  const target = editing;
  if (!target || !window.confirm(`Delete the contact with ${target.call}?`)) return;
  try {
    if (!target.queued) await request('delete', { id: target.id, tablet: me });
    else unqueue(target.id);
    if (st) { st.mine = st.mine.filter((q) => q.id !== target.id); save('state', st); }
    clearForm();
    setStatus(`Deleted ${target.call}`, 'good');
    poll();
  } catch (err) { showError(err instanceof Refused ? err : new Error('No station answered, so it was not deleted. Try again')); }
}

// ---- help while typing --------------------------------------------------
let checkTimer;
let checkRun = 0; // goes up when a check still under way no longer matters
function stopCheck() {
  clearTimeout(checkTimer);
  checkRun++;
}

function scheduleCheck() {
  stopCheck();
  if (!editing) setStatus('');
  F.call.classList.remove('dupe');
  checkTimer = setTimeout(check, 200);
}

async function check() {
  const run = checkRun;
  const text = upper(F.call).replace(/\s+/g, '');
  $('hints').innerHTML = '';
  if (!text) return;
  const band = $('fBand').value; const mode = $('fMode').value;
  const dupe = () => { F.call.classList.add('dupe'); setStatus(`DUPE: ${text} already worked on ${band} ${group(mode)}`, 'bad'); };
  if (!st.general && !editing && queue().some((q) => q.fields.call === text && q.fields.band === band && group(q.fields.mode) === group(mode))) { dupe(); return; }
  if (!online) return;
  let r;
  try { r = await request(`check?${new URLSearchParams({ call: text, band, mode, role: me.role })}`); } catch { return; }
  if (run !== checkRun) return; // typed on or logged since
  if (!(editing && editing.call === r.call)) {
    const here = r.today.filter((w) => w.band === band && w.mode === mode);
    const elsewhere = r.worked.filter((w) => !(w.band === band && w.mode_group === group(mode)));
    if (r.dupe) dupe();
    else if (here.length) setStatus(`${r.call} already worked today on ${band} ${mode}`, 'warn');
    else if (r.last) setStatus(`${r.call} worked before: ${[r.last.name, r.last.qth, r.last.state].filter(Boolean).join(', ') || `${r.last.band} ${r.last.mode}`}`, 'good');
    else if (elsewhere.length) setStatus(`${r.call} worked on ${elsewhere.map((w) => `${w.band} ${w.mode_group}`).join(', ')}: new here`, 'good');
  }
  if (document.activeElement !== F.section) $('hints').innerHTML = r.partials.filter((c) => c !== r.call).slice(0, 8).map((c) => `<button type="button" data-call="${esc(c)}">${esc(c)}</button>`).join('');
}

function sectionHints() {
  $('hints').innerHTML = sectionMatches(F.section.value).slice(0, 8).map(([c, n]) => `<button type="button" data-section="${esc(c)}">${esc(c)} <small>${esc(n)}</small></button>`).join('');
}

// ---- drawing ---------------------------------------------------------------
const show = (id, on) => $(id).classList.toggle('hidden', !on);

function fillChoices() {
  $('fBand').innerHTML = st.bands.map((b) => `<option>${esc(b)}</option>`).join('');
  $('fMode').innerHTML = st.modes.map((m) => `<option>${esc(m.id)}</option>`).join('');
  if (!st.bands.includes(me.band)) me.band = '20m';
  $('fBand').value = me.band; $('fMode').value = me.mode;
  for (const [cls, on] of [['contest', !st.general], ['general', st.general], ['pota', st.pota]]) document.querySelectorAll(`.${cls}`).forEach((el) => el.classList.toggle('hidden', !on));
  fillRst();
}

function render() {
  const waiting = queue();
  const refused = waiting.filter((q) => q.error).length;
  const n = waiting.length - refused;
  const s = (k) => (k === 1 ? '' : 's');
  const link = $('link');
  show('link', Boolean(code) && Boolean(!online || refused));
  link.className = `link ${online ? 'wait' : 'off'}${link.classList.contains('hidden') ? ' hidden' : ''}`;
  link.textContent = !online
    ? `No station answers. ${n ? `${n} contact${s(n)} waiting on this tablet.` : 'You can keep logging.'} Keep this page open.`
    : `${refused} contact${s(refused)} could not be logged. Tap ${refused === 1 ? 'it' : 'them'} below to fix.`;

  const ask = !code ? 'codeForm' : !st ? '' : !me.operator || changingWho ? 'whoForm' : 'logger';
  for (const id of ['codeForm', 'whoForm', 'logger']) show(id, id === ask);
  show('btnWho', ask === 'logger');
  if (!st) return;
  $('evCall').textContent = st.eventCall;
  $('evInfo').textContent = st.general ? st.eventName : `${st.eventClass} ${st.eventSection} · ${st.eventName}`;
  $('btnWho').textContent = `OP ${me.operator}`;
  show('clash', Boolean(st.clash) && online);
  if (st.clash) $('clash').textContent = `${st.clash.name} (${st.clash.operator || 'no operator'}) is also on ${me.band} ${group(me.mode)}.${st.general ? '' : ' Only one signal per band and mode is allowed.'}`;
  $('entry').classList.toggle('editing', Boolean(editing));
  $('btnLog').textContent = editing ? (editing.queued ? 'Save and log' : 'Save') : 'Log';
  $('btnClear').textContent = editing ? 'Cancel' : 'Clear';
  show('btnDelete', Boolean(editing));

  const rows = [
    ...waiting.slice().sort((a, b) => b.at - a.at).map((q) => ({ ...q.fields, id: q.id, ts: new Date(q.at + clockOffset).toISOString(), tag: q.error ? 'Fix this' : 'Waiting', bad: Boolean(q.error) })),
    ...st.mine.filter((q) => !waiting.some((w) => w.id === q.id)).map((q) => ({ ...q, tag: q.dupe ? 'Dupe' : '' })),
  ];
  $('count').textContent = online ? `${st.qsos} in the whole log` : '';
  show('tapHelp', rows.length > 0);
  $('list').innerHTML = rows.map((q) => `<li><button type="button" data-id="${esc(q.id)}"><span class="t">${esc(q.ts.slice(11, 16))}</span><span class="c">${esc(q.call)}</span><span>${esc([q.class, q.section, q.name, q.state, q.their_parks].filter(Boolean).join(' '))}</span>${q.tag ? `<span class="tag ${q.bad ? 'bad' : ''}">${q.tag}</span>` : ''}<span class="r">${esc(q.band)} ${esc(q.mode)}</span></button></li>`).join('');
}

function openWho() {
  changingWho = true;
  render();
  $('wOp').value = me.operator; $('wName').value = me.name;
  $('wGota').checked = me.role === 'gota';
  show('wGotaRow', st.gota);
  $('whoMsg').textContent = '';
  $('opList').innerHTML = st.operators.map((o) => `<button type="button" data-op="${esc(o.call)}">${esc(o.call)}</button>`).join('');
}

function setTheme(t) {
  document.documentElement.dataset.theme = t;
  $('btnTheme').textContent = t === 'dark' ? 'Day' : 'Night';
  save('theme', t);
}

// ---- wiring ----------------------------------------------------------------
$('codeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  code = $('code').value.trim();
  $('codeMsg').textContent = '';
  if (!code) return;
  await (polling || Promise.resolve());
  await poll();
  if (!code) return; // refused, and says so
  if (!online && !st) { askCode('No station answered. Is the tablet on the event wifi?'); return; }
  save('code', code);
  $('code').value = '';
  if (!me.operator) openWho();
});
$('whoForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const op = upper($('wOp')).replace(/\s+/g, '');
  if (!/^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9/]{3,15}$/.test(op)) { $('whoMsg').textContent = 'Enter the operator\'s callsign'; return; }
  Object.assign(me, { operator: op, name: $('wName').value.trim() || 'Tablet 1', role: st.gota && $('wGota').checked ? 'gota' : 'main' });
  save('tablet', me);
  changingWho = false;
  render();
  poll();
  F.call.focus();
});
$('opList').addEventListener('click', (e) => { const b = e.target.closest('[data-op]'); if (b) $('wOp').value = b.dataset.op; });
$('btnWho').addEventListener('click', openWho);
$('btnTheme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
$('entry').addEventListener('submit', (e) => {
  e.preventDefault();
  // Go on the keyboard moves to the next empty box first.
  const empty = st.general ? null : ['call', 'class', 'section'].find((k) => !F[k].value.trim());
  if (empty && F[empty] !== document.activeElement && document.activeElement.dataset.f) { F[empty].focus(); return; }
  submit();
});
// Space moves on, as on the stations.
for (const [from, to] of [['call', 'class'], ['class', 'section']]) {
  F[from].addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); (st.general ? F.rst_rcvd : F[to]).focus(); } });
}
F.call.addEventListener('input', scheduleCheck);
F.section.addEventListener('input', sectionHints);
F.section.addEventListener('focus', () => { $('hints').innerHTML = ''; });
$('hints').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.section) { F.section.value = b.dataset.section; $('hints').innerHTML = ''; F.section.focus(); }
  else { F.call.value = b.dataset.call; scheduleCheck(); F.call.focus(); }
});
for (const [id, k] of [['fBand', 'band'], ['fMode', 'mode']]) {
  $(id).addEventListener('change', () => {
    if (!editing) { me[k] = $(id).value; save('tablet', me); Promise.resolve(polling).then(poll); }
    fillRst();
    scheduleCheck();
  });
}
$('btnClear').addEventListener('click', () => { clearForm(); setStatus(''); F.call.focus(); });
$('btnDelete').addEventListener('click', remove);
$('list').addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) startEdit(b.dataset.id); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
window.addEventListener('online', poll);

setTheme(load('theme', 'light'));
// The QR code carries the tablet code after the #, which browsers don't send anywhere.
const fromQr = /^#code=(\d{6})$/.exec(location.hash);
if (fromQr) { code = fromQr[1]; save('code', code); history.replaceState(null, '', location.pathname); }
if (st) fillChoices();
render();
if (!code) $('code').focus();
poll().then(() => { if (code && st && !me.operator) openWho(); });
setInterval(poll, POLL_MS);
setInterval(() => { $('clock').textContent = `${new Date(Date.now() + clockOffset).toISOString().slice(11, 19)}Z`; }, 500);
