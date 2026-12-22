'use strict';

// N4JHC Logger network admin page. Read-only: it only ever GETs /api/status, /api/contacts and /api/history.

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let data = null;
let paused = false;
let timer = null;
let lastOk = 0;

// ---- formatting --------------------------------------------------------------
function ago(ms, now = Date.now()) {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
}
function dur(sec) {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86400); const h = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m ${Math.floor(sec % 60)}s`;
}
function bytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
const num = (n) => (n == null ? '—' : Number(n).toLocaleString());
const time = (ms) => (ms ? new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
const nameOf = (s) => s?.station?.name || (s?.id ? s.id.slice(0, 8) : '?');
const osName = (p) => ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[p] || p || '?');
const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);
// Plain words for the network errors Node reports.
const why = (e) => ({ ECONNREFUSED: 'Refused (logger not running?)', EHOSTUNREACH: 'Unreachable', ENETUNREACH: 'No route', ETIMEDOUT: 'Timed out', ECONNRESET: 'Connection reset', EHOSTDOWN: 'Host down' }[e] || e);
const skewText = (ms) => (ms == null ? '—' : Math.abs(ms) < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

// ---- theme -------------------------------------------------------------------
function setTheme(t) {
  document.documentElement.dataset.theme = t === 'dark' ? 'dark' : '';
  $('btnTheme').textContent = t === 'dark' ? 'Day' : 'Night';
  try { localStorage.setItem('n4jhc-admin-theme', t); } catch { /* private mode */ }
}
setTheme((() => { try { return localStorage.getItem('n4jhc-admin-theme') || 'light'; } catch { return 'light'; } })());
$('btnTheme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

// ---- login -------------------------------------------------------------------
function showLogin(msg = '') {
  $('login').classList.remove('hidden');
  $('app').classList.add('hidden');
  $('btnLogout').classList.add('hidden');
  $('btnPause').classList.add('hidden');
  $('loginMsg').textContent = msg;
  $('pw').focus();
}
$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginMsg').textContent = '';
  try {
    const r = await fetch('api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('pw').value }) });
    const j = await r.json();
    if (!j.ok) { $('loginMsg').textContent = j.error || 'Could not log in'; return; }
    $('pw').value = '';
    poll();
  } catch { $('loginMsg').textContent = 'Could not reach the station'; }
});
$('btnLogout').addEventListener('click', async () => { await fetch('api/logout', { method: 'POST' }).catch(() => {}); data = null; resetContacts(); resetHistory(); showLogin(); });
$('btnPause').addEventListener('click', () => { paused = !paused; $('btnPause').textContent = paused ? 'Resume' : 'Pause'; if (!paused) poll(); });

// ---- polling -----------------------------------------------------------------
async function poll() {
  clearTimeout(timer);
  try {
    const r = await fetch('api/status', { cache: 'no-store' });
    if (r.status === 401) { showLogin(); return; }
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    data = j.value;
    lastOk = Date.now();
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    $('btnLogout').classList.remove('hidden');
    $('btnPause').classList.remove('hidden');
    render();
  } catch {
    $('updated').innerHTML = `<span class="bad">✗ Can't reach the station · last update ${esc(ago(lastOk))}</span>`;
  }
  if (!paused) timer = setTimeout(poll, 2000);
}
setInterval(() => { if (data && Date.now() - lastOk < 5000) $('updated').textContent = `Updated ${time(lastOk)}`; }, 1000);

// ---- derived -----------------------------------------------------------------
// One link: what station `from` knows about station `toId`.
function linkOf(from, toId) {
  return (from.sync?.peers || []).find((p) => p.id === toId) || null;
}
function stationState(s) {
  if (s.self) return { cls: 'on', text: 'This one' };
  if (s.reachable) return { cls: 'on', text: 'Online' };
  return { cls: 'off', text: s.statusError === 'Offline' ? 'Offline' : 'No status' };
}

function alerts(d) {
  const out = [];
  const seen = new Set();
  const add = (cls, text) => { if (!seen.has(text)) { seen.add(text); out.push({ cls, text }); } };
  for (const s of d.stations) {
    if (!s.reachable) add('bad', `${nameOf(s)} is not answering (${s.statusError}). Last seen ${ago(s.lastSeen)}.`);
    for (const w of s.warnings || []) add('warn', `${nameOf(s)}: ${w.text}`);
    if (s.reachable && s.behind > 0) add('warn', `${nameOf(s)} is missing ${s.behind} change${s.behind === 1 ? '' : 's'} that other stations hold.`);
    if (s.upload?.state === 'error') add('warn', `${nameOf(s)} can't reach the public dashboard: ${s.upload.lastError}`);
    if (s.rig?.enabled && !s.rig.connected) add('warn', `${nameOf(s)}: radio is set up but not connected${s.rig.error ? ` (${s.rig.error})` : ''}.`);
    for (const x of (s.self && s.operators?.onAir?.doubled) || []) add('warn', `${x.call} is signed in on ${x.stations.join(' and ')} at the same time.`);
    if (s.system?.onBattery) add('warn', `${nameOf(s)} is running on battery.`);
    const rej = s.sync?.stats?.rejected?.recent || [];
    const fresh = rej.filter((r) => d.at - r.at < 10 * 60000);
    if (fresh.length) add('bad', `${nameOf(s)} refused ${fresh.reduce((a, r) => a + r.count, 0)} sync request(s) in the last 10 minutes from ${[...new Set(fresh.map((r) => r.address))].join(', ')} (wrong event key?).`);
  }
  return out;
}

// ---- render ------------------------------------------------------------------
function render() {
  const d = data;
  const self = d.stations.find((s) => s.self);
  $('eventLine').textContent = self.event.name ? `${self.event.call} · ${self.event.name}` : `${self.event.call} ${self.event.class} ${self.event.section} · ${self.event.id}`;
  const ts = (self.interfaces || []).find((i) => i.tailscale);
  $('viaLine').textContent = `Viewing through ${nameOf(self)} (${self.app.hostname}${ts ? `, Tailscale ${ts.address}` : ''})`;
  document.title = `${d.stations.filter((s) => s.reachable).length}/${d.stations.length} · N4JHC network admin`;

  $('alerts').innerHTML = alerts(d).map((a) => `<div class="alert ${a.cls}"><span class="icon">${a.cls === 'bad' ? '✗' : '⚠'}</span>${esc(a.text)}</div>`).join('');
  renderTiles(d);
  renderComputers(d);
  renderOperators(d);
  renderMesh(d);
  renderLinks(d);
  renderTraffic(d);
  renderDetails(d);
  renderSecurity(d);
  renderEvents(d);
  // The log is fetched only when it changed, not on every refresh.
  if (logVersion(d) !== contactsFor) loadContacts();
  if (logVersion(d) !== historyFor) loadHistory();
}

function tile(label, value, sub, cls = '') {
  return `<div class="tile ${cls}"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="sub">${esc(sub)}</div></div>`;
}

function renderTiles(d) {
  const reach = d.stations.filter((s) => s.reachable);
  const behind = reach.filter((s) => s.behind > 0);
  const qsos = Math.max(0, ...reach.map((s) => s.log?.qsos || 0));
  const last10 = Math.max(0, ...reach.map((s) => s.log?.last10 || 0));
  const links = reach.flatMap((s) => (s.sync?.peers || []).filter((p) => p.online && p.link?.rttMs != null));
  const worst = links.reduce((m, p) => Math.max(m, p.link.rttMs), 0);
  const skews = links.map((p) => p.clockSkewMs).filter((x) => x != null);
  const spread = skews.length ? Math.max(...skews.map(Math.abs)) : null;
  const lastMin = sumHistory(d, 1);
  const uploading = reach.filter((s) => s.upload?.configured);
  const upOk = uploading.filter((s) => s.upload.state === 'ok');
  const rigs = reach.filter((s) => s.rig?.enabled);
  const rigOk = rigs.filter((s) => s.rig.connected);
  const totalFail = reach.reduce((a, s) => a + (s.sync?.stats?.pulls?.failed || 0), 0);
  const totalOk = reach.reduce((a, s) => a + (s.sync?.stats?.pulls?.ok || 0), 0);
  $('tiles').innerHTML = [
    tile('Stations online', `${reach.length}/${d.stations.length}`, d.stations.length === reach.length ? 'every station answering' : `${d.stations.length - reach.length} not answering`, reach.length === d.stations.length ? 'good' : 'bad'),
    tile('Logs in sync', behind.length ? `${behind.length} behind` : 'All match', `${num(d.totalChanges)} changes across ${Object.keys(d.union).length} origin${Object.keys(d.union).length === 1 ? '' : 's'}`, behind.length ? 'warn' : 'good'),
    tile('QSOs', num(qsos), `${last10} in the last 10 min${self(d).log?.score == null ? '' : ` · score ${num(self(d).log.score)}`}`),
    tile('Sync pulls / min', num(lastMin.pullsOk), `${lastMin.pullsFailed} failed · ${bytes(lastMin.bytesIn)} in`, lastMin.pullsFailed ? 'warn' : ''),
    tile('Pull success', totalOk + totalFail ? `${pct(totalOk, totalOk + totalFail)}%` : '—', `${num(totalOk)} ok · ${num(totalFail)} failed since start`, totalFail && pct(totalOk, totalOk + totalFail) < 95 ? 'warn' : ''),
    tile('Slowest link', worst ? `${worst} ms` : '—', 'average round trip', worst > 1000 ? 'warn' : ''),
    tile('Clock spread', spread == null ? '—' : skewText(spread), 'largest difference seen', spread > 60000 ? 'bad' : spread > 5000 ? 'warn' : ''),
    tile('Dashboard upload', uploading.length ? `${upOk.length}/${uploading.length}` : 'Off', uploading.length ? 'stations reaching it' : 'no Worker URL set', uploading.length && !upOk.length ? 'warn' : ''),
    tile('Radios', rigs.length ? `${rigOk.length}/${rigs.length}` : 'None', 'connected over CI-V', rigs.length && rigOk.length < rigs.length ? 'warn' : ''),
  ].join('');
}
const self = (d) => d.stations.find((s) => s.self);

function renderComputers(d) {
  const head = ['Station', 'State', 'Operator', 'Band / mode', 'Radio', 'Computer', 'App', 'Addresses', 'Up', 'CPU', 'Memory', 'Power', 'QSOs', 'Behind', 'Upload', 'Backup'];
  const rows = d.stations.map((s) => {
    const st = stationState(s);
    const sys = s.system || {};
    const memUsed = sys.memTotal ? sys.memTotal - sys.memFree : null;
    const ips = (s.interfaces || []).map((i) => `${esc(i.address)}${i.tailscale ? '<span class="badge ts">TAILSCALE</span>' : ''}`).join('<br>') || esc(s.via?.address || '');
    const rig = !s.rig ? '—' : !s.rig.enabled ? '<span class="muted">none</span>' : s.rig.connected ? `<span class="good">✓</span> ${esc(s.rig.freqKhz ? `${s.rig.freqKhz.toFixed(1)} kHz` : '')} ${esc(s.rig.mode || '')}` : `<span class="bad">✗ ${esc(s.rig.error || 'not connected')}</span>`;
    const up = !s.upload ? '—' : !s.upload.configured ? '<span class="muted">off</span>' : s.upload.state === 'ok' ? `<span class="good">✓</span> ${esc(ago(s.upload.lastOk, d.at))}` : `<span class="bad">✗</span> ${esc(s.upload.lastError || s.upload.state)}`;
    const backup = !s.backup ? '—' : s.backup.error ? `<span class="bad">✗ ${esc(s.backup.error)}</span>` : esc(ago(s.backup.at, d.at));
    return `<tr class="${s.self ? 'self' : ''}">
      <td><span class="name">${esc(nameOf(s))}</span>${s.station?.role && s.station.role !== 'main' ? `<span class="badge">${esc(s.station.role.toUpperCase())}</span>` : ''}<div class="muted small mono">${esc(s.id.slice(0, 8))}</div></td>
      <td><span class="state ${st.cls}">${esc(st.text)}</span>${!s.reachable ? `<div class="muted small">${esc(s.statusError)} · ${esc(ago(s.lastSeen, d.at))}</div>` : ''}</td>
      <td class="mono">${esc(s.station?.operator || '—')}</td>
      <td class="mono">${esc(s.station?.band || '')} ${esc(s.station?.mode || '')}</td>
      <td>${rig}</td>
      <td>${s.app ? `${esc(s.app.hostname)}<div class="muted small">${esc(osName(s.app.platform))} ${esc(s.app.arch)}</div>` : '—'}</td>
      <td class="mono">${esc(s.app?.version || '—')}</td>
      <td class="mono small">${ips}</td>
      <td class="num">${s.system ? `${esc(dur(sys.appUptimeS))}<div class="muted small">PC ${esc(dur(sys.uptimeS))}</div>` : '—'}</td>
      <td class="num">${sys.cpuPct == null ? '—' : `${sys.cpuPct}%`}${sys.cpuPct != null ? `<div class="meter${sys.cpuPct > 85 ? ' hot' : ''}"><i style="width:${Math.min(100, sys.cpuPct)}%"></i></div>` : ''}</td>
      <td class="num">${memUsed == null ? '—' : `${pct(memUsed, sys.memTotal)}%<div class="muted small">${esc(bytes(sys.rss))} app</div>`}</td>
      <td>${sys.onBattery == null ? '—' : sys.onBattery ? '<span class="warn">⚠ Battery</span>' : 'AC'}</td>
      <td class="num">${num(s.log?.qsos)}<div class="muted small">${s.log ? `${s.log.last60}/hr` : ''}</div></td>
      <td class="num">${!s.reachable ? `<span class="muted" title="From what it last told another station">${num(s.behind)}?</span>` : s.behind ? `<span class="warn">${num(s.behind)}</span>` : '<span class="good">0</span>'}</td>
      <td>${up}</td>
      <td>${backup}</td></tr>`;
  });
  $('computers').innerHTML = `<thead><tr>${head.map((h) => `<th${['Up', 'CPU', 'Memory', 'QSOs', 'Behind'].includes(h) ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody>`;
}

function utcTime(ms) { return ms ? new Date(ms).toISOString().slice(11, 16) + 'z' : ''; }

function renderOperators(d) {
  const ops = self(d).operators;
  if (!ops) { $('opsAir').innerHTML = ''; $('opsTable').innerHTML = '<tbody><tr><td class="muted">This station is on an older version without operator stats.</td></tr></tbody>'; return; }
  const air = ops.onAir?.stations || [];
  $('opsAir').innerHTML = `<thead><tr><th>Station</th><th>Operator</th><th>Band / mode</th><th>On since</th><th class="num">Their QSOs, 60 min</th><th>Last QSO</th></tr></thead><tbody>${air.map((r) => `
    <tr class="${r.self ? 'self' : ''}"><td><span class="name">${esc(r.name || '(unnamed)')}</span>${r.online ? '' : ' <span class="muted small">offline</span>'}</td>
    <td>${r.operator ? `<span class="mono">${esc(r.operator)}</span> ${esc(r.operatorName)}` : '<span class="muted">nobody</span>'}</td>
    <td class="mono">${esc(r.band)} ${esc(r.mode)}</td>
    <td>${r.run ? `${esc(utcTime(r.runSince))} <span class="muted small">${esc(ago(r.runSince, d.at))}, ${r.run} QSOs</span>` : '<span class="muted">no QSOs yet</span>'}</td>
    <td class="num">${r.last60}</td><td>${r.lastQsoAt ? `${esc(utcTime(r.lastQsoAt))} <span class="muted small">${esc(ago(r.lastQsoAt, d.at))}</span>` : ''}</td></tr>`).join('')}</tbody>`;
  const bands = ops.bandsUsed || [];
  const head = ['Operator', 'QSOs', 'Share', 'Points', 'CW', 'Phone', 'Digital', ...bands, '60 min', 'Per hour', 'Best hour', 'Last QSO'];
  $('opsTable').innerHTML = `<thead><tr>${head.map((h, i) => `<th${i > 0 && i < head.length - 1 ? ' class="num"' : ''}>${esc(h)}</th>`).join('')}</tr></thead><tbody>${(ops.operators || []).map((o) => `
    <tr><td>${o.call ? `<span class="mono">${esc(o.call)}</span> ${esc(o.name)}` : '<span class="muted">(no operator)</span>'}</td>
    <td class="num">${num(o.qsos)}</td><td class="num">${Math.round(o.share * 100)}%</td><td class="num">${num(o.points)}</td>
    ${['CW', 'PH', 'DG'].map((g) => `<td class="num">${o.modes[g] || 0}</td>`).join('')}
    ${bands.map((b) => `<td class="num">${o.bands[b] || 0}</td>`).join('')}
    <td class="num">${o.last60}</td><td class="num">${o.perHour}</td><td class="num">${o.bestHour.count}</td>
    <td>${o.lastAt ? `${esc(utcTime(o.lastAt))} <span class="muted small">${esc(o.lastStation)}</span>` : ''}</td></tr>`).join('') || `<tr><td colspan="${head.length}" class="muted">No QSOs yet.</td></tr>`}</tbody>`;
}

// ---- contacts ------------------------------------------------------------------
// The whole log as held by the station this page is opened on. It filters and
// sends a page at a time, so a big log stays quick over Tailscale.
const PAGE = 200;
const ALL = 20000;
let contactsFor = null; // log version the shown contacts belong to
let contactsLimit = PAGE;
let contactsReq = 0;
const CONTACT_FILTERS = ['cText', 'cBand', 'cGroup', 'cStation', 'cOperator'];

const logVersion = (d) => JSON.stringify([self(d).event.id, self(d).vector]);

// Logging out takes the contacts off the page too.
function resetContacts() {
  contactsReq += 1;
  contactsFor = null;
  contactsLimit = PAGE;
  $('contacts').innerHTML = '';
  $('contactsCount').textContent = '';
  $('contactsMore').classList.add('hidden');
}

async function loadContacts() {
  if (!data) return;
  const version = logVersion(data);
  contactsFor = version;
  const req = ++contactsReq;
  const p = new URLSearchParams({
    text: $('cText').value, band: $('cBand').value, group: $('cGroup').value, station: $('cStation').value,
    operator: $('cOperator').value, dupes: $('cDupes').checked ? '1' : '', limit: contactsLimit,
  });
  try {
    const r = await fetch(`api/contacts?${p}`, { cache: 'no-store' });
    if (req !== contactsReq) return; // a newer search is on its way
    if (r.status === 401) { showLogin(); return; }
    const j = await r.json();
    if (req !== contactsReq) return;
    if (!j.ok) throw new Error(j.error);
    renderContacts(j.value);
  } catch {
    if (req !== contactsReq) return;
    contactsFor = null; // try again on the next refresh
    $('contactsCount').innerHTML = '<span class="bad">✗ Could not load the contacts, trying again</span>';
  }
}

function fillChoices(id, all, values) {
  const sel = $(id);
  const cur = sel.value;
  // Keep a picked filter even if its last contact was just deleted.
  const list = cur && !values.includes(cur) ? [...values, cur] : values;
  const want = JSON.stringify(list);
  if (sel.dataset.list === want) return;
  sel.innerHTML = `<option value="">${esc(all)}</option>${list.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}`;
  sel.value = cur;
  sel.dataset.list = want;
}

const utcDay = (ms) => new Date(ms).toISOString().slice(5, 10);

function renderContacts(c) {
  fillChoices('cBand', 'All bands', c.choices.bands);
  fillChoices('cStation', 'All stations', c.choices.stations);
  fillChoices('cOperator', 'All operators', c.choices.operators);
  const behind = self(data).behind;
  const general = self(data).event.contest === 'GENERAL';
  const counts = c.matched === c.total ? `${num(c.total)} in the log` : `${num(c.matched)} of ${num(c.total)} match`;
  $('contactsCount').textContent = `${counts}${c.rows.length < c.matched ? `, newest ${num(c.rows.length)} shown` : ', newest first'}${behind ? ` · this station is still missing ${num(behind)} change${behind === 1 ? '' : 's'} from the others` : ''}`;
  $('contacts').innerHTML = `<thead><tr><th>Time (UTC)</th><th>Call</th>${general ? '<th>Name</th><th>QTH</th><th>State</th><th>Reports</th>' : '<th>Class</th><th>Section</th>'}<th>Band</th><th>Mode</th><th class="num">kHz</th><th>Operator</th><th>Station</th></tr></thead><tbody>${c.rows.map((q) => `
    <tr class="${q.dupe ? 'dupe' : ''}"><td class="mono"><span class="muted">${esc(utcDay(q.ts_epoch))}</span> ${esc(utcTime(q.ts_epoch))}</td>
    <td class="mono"><span class="name">${esc(q.call)}</span>${q.dupe ? ' <span class="badge dupe">DUPE</span>' : ''}</td>
    ${general ? `<td>${esc(q.name)}</td><td>${esc([q.qth, String(q.their_parks || '').replace(/,/g, ' ')].filter(Boolean).join(' · '))}</td><td class="mono">${esc(q.state)}</td><td class="mono">${esc([q.rst_sent, q.rst_rcvd].filter(Boolean).join(' / '))}</td>` : `<td class="mono">${esc(q.class)}</td><td class="mono">${esc(q.section)}</td>`}<td class="mono">${esc(q.band)}</td><td class="mono">${esc(q.mode)}</td>
    <td class="num">${q.freq_khz == null ? '' : esc(Number(q.freq_khz).toFixed(1))}</td>
    <td class="mono">${esc(q.operator)}</td><td>${esc(q.station_name)}${q.role && q.role !== 'main' ? `<span class="badge">${esc(q.role.toUpperCase())}</span>` : ''}</td></tr>`).join('')
    || `<tr><td colspan="${general ? 11 : 9}" class="muted">${c.total ? 'No contacts match.' : 'No contacts yet.'}</td></tr>`}</tbody>`;
  $('contactsMore').classList.toggle('hidden', c.rows.length >= c.matched || contactsLimit >= ALL);
}

let findTimer = null;
function filterContacts() { clearTimeout(findTimer); contactsLimit = PAGE; loadContacts(); }
$('cText').addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(filterContacts, 200); });
for (const id of ['cBand', 'cGroup', 'cStation', 'cOperator', 'cDupes']) $(id).addEventListener('change', filterContacts);
$('cClear').addEventListener('click', () => { for (const id of CONTACT_FILTERS) $(id).value = ''; $('cDupes').checked = false; filterContacts(); });
$('cMore').addEventListener('click', () => { contactsLimit += PAGE; loadContacts(); });
$('cAll').addEventListener('click', () => { contactsLimit = ALL; loadContacts(); });

// ---- edits and deletes -----------------------------------------------------------
let historyFor = null; // log version the shown history belongs to
let historyLimit = PAGE;
let historyReq = 0;
const HISTORY_FILTERS = ['hText', 'hKind', 'hStation', 'hOperator'];
const KINDS = { edit: ['Edited', ''], delete: ['Deleted', 'del'], restore: ['Brought back', ''] };

function resetHistory() {
  historyReq += 1;
  historyFor = null;
  historyLimit = PAGE;
  $('history').innerHTML = '';
  $('historyCount').textContent = '';
  $('historyMore').classList.add('hidden');
}

async function loadHistory() {
  if (!data) return;
  historyFor = logVersion(data);
  const req = ++historyReq;
  const p = new URLSearchParams({ text: $('hText').value, kind: $('hKind').value, station: $('hStation').value, operator: $('hOperator').value, limit: historyLimit });
  try {
    const r = await fetch(`api/history?${p}`, { cache: 'no-store' });
    if (req !== historyReq) return; // a newer search is on its way
    if (r.status === 401) { showLogin(); return; }
    const j = await r.json();
    if (req !== historyReq) return;
    if (!j.ok) throw new Error(j.error);
    renderHistory(j.value);
  } catch {
    if (req !== historyReq) return;
    historyFor = null; // try again on the next refresh
    $('historyCount').innerHTML = '<span class="bad">✗ Could not load the edits, trying again</span>';
  }
}

const utcStamp = (ms) => `${utcDay(ms)} ${utcTime(ms)}`;

function changeText(e) {
  if (e.kind === 'delete') {
    return `<span class="muted">was</span> <span class="mono">${esc([e.class, e.section || e.state].filter(Boolean).join(' '))}</span> ${esc(e.band)} ${esc(e.mode)}`;
  }
  const show = (f, v) => (v === '' ? '<span class="muted">(blank)</span>' : `<span class="mono">${esc(f.field === 'ts_epoch' ? utcStamp(v) : f.field === 'freq_khz' ? Number(v).toFixed(1) : v)}</span>`);
  const list = e.fields.map((f) => `<div>${esc(f.label)}: ${show(f, f.from)} → <strong>${show(f, f.to)}</strong></div>`).join('');
  return e.kind === 'restore' ? `<div class="muted">An edit saved after the delete put it back</div>${list}` : list;
}

function renderHistory(h) {
  fillChoices('hStation', 'Changed at any station', h.choices.stations);
  fillChoices('hOperator', 'Changed by anyone', h.choices.operators);
  const counts = h.matched === h.total ? `${num(h.total)} in this log` : `${num(h.matched)} of ${num(h.total)} match`;
  $('historyCount').textContent = `${counts}${h.rows.length < h.matched ? `, newest ${num(h.rows.length)} shown` : h.total ? ', newest first' : ''}`;
  $('history').innerHTML = `<thead><tr><th>Changed (UTC)</th><th>Contact</th><th>What</th><th>Change</th><th>Changed by</th><th>At station</th><th>First logged</th></tr></thead><tbody>${h.rows.map((e) => `
    <tr><td class="mono"><span class="muted">${esc(utcDay(e.at))}</span> ${esc(utcTime(e.at))}</td>
    <td class="mono"><span class="name">${esc(e.call)}</span></td>
    <td><span class="badge kind ${KINDS[e.kind][1]}">${KINDS[e.kind][0]}</span></td>
    <td class="change">${changeText(e)}</td>
    <td>${e.by ? `<span class="mono">${esc(e.by)}</span>` : `<span class="muted">${e.known ? 'nobody signed in' : 'not recorded'}</span>`}</td>
    <td>${esc(e.station) || '<span class="muted">(unnamed)</span>'}</td>
    <td><span class="mono">${esc(utcStamp(e.logged_at))}</span> <span class="muted">${esc([e.logged_by, e.logged_station].filter(Boolean).join(', '))}</span></td></tr>`).join('')
    || `<tr><td colspan="7" class="muted">${h.total ? 'No edits or deletes match.' : 'No contact has been edited or deleted.'}</td></tr>`}</tbody>`;
  $('historyMore').classList.toggle('hidden', h.rows.length >= h.matched || historyLimit >= ALL);
}

let findEditTimer = null;
function filterHistory() { clearTimeout(findEditTimer); historyLimit = PAGE; loadHistory(); }
$('hText').addEventListener('input', () => { clearTimeout(findEditTimer); findEditTimer = setTimeout(filterHistory, 200); });
for (const id of ['hKind', 'hStation', 'hOperator']) $(id).addEventListener('change', filterHistory);
$('hClear').addEventListener('click', () => { for (const id of HISTORY_FILTERS) $(id).value = ''; filterHistory(); });
$('hMore').addEventListener('click', () => { historyLimit += PAGE; loadHistory(); });
$('hAll').addEventListener('click', () => { historyLimit = ALL; loadHistory(); });

function renderMesh(d) {
  const st = d.stations;
  const head = `<tr><th class="row">from ↓ · to →</th>${st.map((s) => `<th>${esc(nameOf(s))}</th>`).join('')}</tr>`;
  const rows = st.map((a) => `<tr><th class="row">${esc(nameOf(a))}</th>${st.map((b) => {
    if (a.id === b.id) return '<td class="self">—</td>';
    if (!a.reachable) return '<td class="unknown" title="No status from this station">?</td>';
    const l = linkOf(a, b.id);
    if (!l) return '<td class="down" title="Has never seen this station">✗ never</td>';
    if (l.online) return `<td class="ok" title="${esc(`${l.address}:${l.port} · avg ${l.link?.rttMs ?? '?'} ms`)}">✓ ${esc(l.link?.lastRttMs ?? '?')} ms</td>`;
    return `<td class="down" title="${esc(l.lastError || '')}">✗ ${esc(why(l.lastError) || 'down')}</td>`;
  }).join('')}</tr>`);
  $('mesh').innerHTML = `<thead>${head}</thead><tbody>${rows.join('')}</tbody>`;
}

function renderLinks(d) {
  const names = Object.fromEntries(d.stations.map((s) => [s.id, nameOf(s)]));
  const rows = [];
  for (const s of d.stations.filter((x) => x.reachable)) {
    for (const p of s.sync?.peers || []) {
      const l = p.link || {};
      const tot = (l.pullsOk || 0) + (l.pullsFailed || 0);
      rows.push(`<tr>
        <td class="name">${esc(nameOf(s))}</td><td class="name">${esc(names[p.id] || p.name || p.address)}</td>
        <td class="mono">${esc(p.address)}:${p.port}${p.manual ? '<span class="badge">MANUAL</span>' : ''}</td>
        <td><span class="state ${p.online ? 'on' : 'off'}">${p.online ? 'Up' : 'Down'}</span><div class="muted small">${p.online ? `since ${esc(time(p.onlineSince))}` : esc(ago(p.lastSeen, d.at))}</div></td>
        <td class="num">${l.lastRttMs ?? '—'}</td><td class="num">${l.rttMs ?? '—'}</td><td class="num">${l.maxRttMs || '—'}</td>
        <td class="num">${num(l.pullsOk)}</td><td class="num">${l.pullsFailed ? `<span class="warn">${num(l.pullsFailed)}</span>` : '0'}</td>
        <td class="num">${tot ? `${pct(l.pullsOk || 0, tot)}%` : '—'}</td>
        <td class="num">${esc(bytes(l.bytesIn))}</td><td class="num">${esc(bytes(l.bytesOut))}</td><td class="num">${num(l.changesIn)}</td>
        <td class="num">${esc(skewText(p.clockSkewMs))}</td>
        <td class="small">${p.lastError ? `<span class="bad">${esc(why(p.lastError))}</span> <span class="muted">${esc(ago(p.lastErrorAt, d.at))}</span>` : '<span class="muted">—</span>'}</td></tr>`);
    }
  }
  const h = ['From', 'To', 'Address', 'State', 'Last ms', 'Avg ms', 'Max ms', 'Pulls ok', 'Failed', 'Success', 'In', 'Out', 'Changes in', 'Clock diff', 'Last error'];
  $('links').innerHTML = `<thead><tr>${h.map((x, i) => `<th${i >= 4 && i <= 13 ? ' class="num"' : ''}>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('') || '<tr><td colspan="15" class="muted">No links yet. Stations need the same event key and the same network.</td></tr>'}</tbody>`;
}

// Add up every reachable station's per-minute history.
function historyByMinute(d) {
  const byT = new Map();
  for (const s of d.stations.filter((x) => x.reachable)) {
    for (const b of s.sync?.history || []) {
      const m = byT.get(b.t) || { t: b.t, pullsOk: 0, pullsFailed: 0, bytesIn: 0, bytesOut: 0, changesIn: 0, changesOut: 0, served: 0 };
      for (const k of Object.keys(m)) if (k !== 't') m[k] += b[k] || 0;
      byT.set(b.t, m);
    }
  }
  const nowMin = Math.floor(d.at / 60000) * 60000;
  const out = [];
  for (let i = 59; i >= 0; i--) {
    const t = nowMin - i * 60000;
    out.push(byT.get(t) || { t, pullsOk: 0, pullsFailed: 0, bytesIn: 0, bytesOut: 0, changesIn: 0, changesOut: 0, served: 0 });
  }
  return out;
}
function sumHistory(d, minutes) {
  const h = historyByMinute(d).slice(-minutes);
  return h.reduce((a, b) => { for (const k of Object.keys(b)) if (k !== 't') a[k] = (a[k] || 0) + b[k]; return a; }, {});
}

function spark(title, series, fmt, bad = false) {
  const W = 300; const H = 70; const n = series.length; const gap = 1;
  const max = Math.max(1, ...series.map((x) => x.v));
  const bw = W / n;
  const bars = series.map((x, i) => {
    const h = x.v ? Math.max(2, (x.v / max) * (H - 4)) : 0;
    const tipText = `${time(x.t).slice(0, 5)} · ${fmt(x.v)}`;
    return `<rect class="hit" x="${i * bw}" y="0" width="${bw}" height="${H}" data-tip="${esc(tipText)}"></rect>`
      + (h ? `<rect class="bar${bad ? ' badbar' : ''}" x="${i * bw + gap / 2}" y="${H - h}" width="${Math.max(1, bw - gap)}" height="${h}" rx="1" data-tip="${esc(tipText)}"></rect>` : '');
  }).join('');
  const nowV = series[series.length - 1]?.v ?? 0;
  return `<div class="spark"><div class="t"><span>${esc(title)}</span><span class="now">${esc(fmt(nowV))} <span class="muted small">this min · peak ${esc(fmt(max === 1 && !series.some((x) => x.v) ? 0 : max))}</span></span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(title)} per minute, last hour">${bars}<line class="axis" x1="0" y1="${H - 0.5}" x2="${W}" y2="${H - 0.5}"></line></svg>
    <div class="ax"><span>60 min ago</span><span>now</span></div></div>`;
}

function renderTraffic(d) {
  const h = historyByMinute(d);
  const s = (k) => h.map((b) => ({ t: b.t, v: typeof k === 'function' ? k(b) : b[k] }));
  $('traffic').innerHTML = [
    spark('Successful pulls', s('pullsOk'), num),
    spark('Failed pulls', s('pullsFailed'), num, true),
    spark('Changes moved', s('changesIn'), num),
    spark('Data moved', s((b) => b.bytesIn + b.bytesOut), bytes),
  ].join('');
}

function kv(pairs) {
  return `<dl class="kv">${pairs.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

function renderDetails(d) {
  $('details').innerHTML = d.stations.filter((s) => s.reachable).map((s) => {
    const sy = s.sync || {}; const st = sy.stats || {}; const sys = s.system || {}; const a = s.app || {};
    return `<div class="card"><h3>${esc(nameOf(s))} ${s.self ? '<span class="badge">VIEWING THROUGH</span>' : ''}</h3>${kv([
      ['Station id', esc(s.id)],
      ['Computer', `${esc(a.hostname)} · ${esc(osName(a.platform))} ${esc(a.osRelease)} ${esc(a.arch)}`],
      a.osVersion && ['OS', esc(a.osVersion)],
      ['CPU', `${esc(sys.cpuCount)} × ${esc(sys.cpuModel)}`],
      ['Memory', `${esc(bytes(sys.memTotal - sys.memFree))} of ${esc(bytes(sys.memTotal))} used · app ${esc(bytes(sys.rss))}`],
      ['Versions', `logger ${esc(a.version)} · Electron ${esc(a.electron)} · Node ${esc(a.node)}`],
      ['Interfaces', (s.interfaces || []).map((i) => `${esc(i.name)} ${esc(i.address)}${i.tailscale ? '<span class="badge ts">TAILSCALE</span>' : ''}`).join('<br>') || '—'],
      ['Ports', `sync TCP ${esc(s.ports?.sync)} · discovery UDP ${esc(s.ports?.udp)}${sy.discovery ? '' : ' (off)'} · admin TCP ${esc(s.ports?.admin ?? 'off')} · Stream Deck 127.0.0.1:${esc(s.ports?.control ?? 'off')}`],
      ['Event key id', esc(s.keyId || '—')],
      ['Database', `${esc(bytes(s.log?.dbBytes))} · ${num(s.log?.qsosAllEvents)} QSOs all events · ${num(s.log?.dupes)} dupes · ${num(s.log?.parked)} parked`],
      ['Last QSO', esc(s.log?.lastQsoAt ? `${time(s.log.lastQsoAt)} (${ago(s.log.lastQsoAt, d.at)})` : 'none')],
      ['Sync vector', Object.entries(s.vector || {}).map(([o, q]) => `${esc(o.slice(0, 8))}:${q}`).join(' ') || '—'],
      ['Served', `${num(st.served?.requests)} requests · ${num(st.served?.changes)} changes · ${esc(bytes(st.served?.bytes))}`],
      ['Pulled', `${num(st.pulls?.ok)} ok · ${num(st.pulls?.failed)} failed · ${num(st.pulls?.changesIn)} changes · ${esc(bytes(st.pulls?.bytesIn))}`],
      ['UDP', `${num(st.udp?.announcesIn)} announcements · ${num(st.udp?.pokesIn)} pokes in · ${num(st.udp?.pokesOut)} out · ${num(st.udp?.foreignKey)} other events`],
      ['Dashboard', s.upload?.configured ? `${esc(s.upload.host)} · ${esc(s.upload.state)} · ${num(s.upload.pending)} waiting · ${num(s.upload.sent)} sent` : 'off'],
      ['Status fetch', s.self ? 'local' : `${esc(s.fetchMs)} ms via ${esc(s.via?.address)}`],
    ])}</div>`;
  }).join('');
}

function renderSecurity(d) {
  const cards = d.stations.filter((s) => s.reachable).map((s) => {
    const rej = s.sync?.stats?.rejected || { count: 0, recent: [] };
    const list = rej.recent.slice().reverse().map((r) => `<tr><td class="mono">${esc(time(r.at))}</td><td class="mono">${esc(r.address)}</td><td>${esc(r.reason)}</td><td class="num">${r.count}</td></tr>`).join('');
    return `<div class="card"><h3>${esc(nameOf(s))}: refused sync requests <span class="${rej.count ? 'bad' : 'good'}">${num(rej.count)}</span></h3>
      ${list ? `<table class="grid"><thead><tr><th>Last</th><th>From</th><th>Why</th><th class="num">Times</th></tr></thead><tbody>${list}</tbody></table>` : '<p class="muted">None. Every request carried the right event key.</p>'}</div>`;
  });
  const me = self(d);
  const logins = (me.admin?.logins || []).map((l) => `<tr><td class="mono">${esc(time(l.at))}</td><td class="mono">${esc(l.ip)}</td><td>${l.ok ? '<span class="good">✓ ok</span>' : `<span class="bad">✗ ${esc(l.why)}</span>`}</td></tr>`).join('');
  cards.unshift(`<div class="card"><h3>Admin logins on ${esc(nameOf(me))}</h3><p class="muted small">${num(me.admin?.sessions)} open session(s). Sessions last 12 hours.</p>
    ${logins ? `<table class="grid"><thead><tr><th>When</th><th>From</th><th>Result</th></tr></thead><tbody>${logins}</tbody></table>` : ''}</div>`);
  $('security').innerHTML = cards.join('');
}

function renderEvents(d) {
  const sel = $('logFilter');
  const opts = d.stations.filter((s) => s.reachable).map((s) => [s.id, nameOf(s)]);
  const want = ['', ...opts.map((o) => o[0])].join('|');
  if (sel.dataset.ids !== want) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">All stations</option>' + opts.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
    sel.value = opts.some((o) => o[0] === cur) ? cur : '';
    sel.dataset.ids = want;
  }
  const rows = [];
  for (const s of d.stations.filter((x) => x.reachable && (!sel.value || x.id === sel.value))) {
    for (const e of s.sync?.events || []) rows.push({ ...e, station: nameOf(s) });
  }
  rows.sort((a, b) => b.at - a.at);
  $('events').innerHTML = `<thead><tr><th>Time</th><th>Station</th><th>Kind</th><th>What happened</th></tr></thead><tbody>${rows.slice(0, 200).map((e) => `<tr><td>${esc(time(e.at))}</td><td class="name">${esc(e.station)}</td><td><span class="kind ${esc(e.kind)}">${esc(e.kind)}</span></td><td>${esc(e.text)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Nothing yet.</td></tr>'}</tbody>`;
}
$('logFilter').addEventListener('change', () => data && renderEvents(data));

// Hover readout for the traffic bars.
document.addEventListener('mousemove', (e) => {
  const t = e.target.closest?.('[data-tip]');
  const tip = $('tip');
  if (!t) { tip.classList.add('hidden'); return; }
  tip.textContent = t.dataset.tip;
  tip.classList.remove('hidden');
  tip.style.left = `${Math.min(window.innerWidth - tip.offsetWidth - 8, e.clientX + 12)}px`;
  tip.style.top = `${e.clientY - 30}px`;
});

poll();
