// N4JHC Logger renderer. Talks to the main process only through window.logger.
import { CwReader } from './cw-reader.js';

const L = window.L;
const api = window.logger;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function call(promise) {
  const r = await promise;
  if (!r.ok) {
    const err = new Error(r.error || 'Error');
    err.field = r.field;
    throw err;
  }
  return r.value;
}

const S = {
  static: null,
  state: null,
  editing: null, // QSO being edited, or null
  worked: new Set(),
  map: null,
  mapLayers: [],
  checkTimer: null,
};

const F = {
  call: $('fCall'), cls: $('fClass'), section: $('fSection'),
  band: $('fBand'), mode: $('fMode'), freq: $('fFreq'), time: $('fTime'), op: $('fOp'),
};
// The exchange boxes of general and special event logs, by QSO field.
const G = { rst_sent: $('fRstSent'), rst_rcvd: $('fRstRcvd'), name: $('fName'), qth: $('fQth'), state: $('fState'), their_parks: $('fPark'), notes: $('fNotes') };

// 59 in phone, 599 in CW and RTTY. FT8 and FT4 reports are in dB, so no guess there.
function usualRst(modeId) {
  return modeGroup(modeId) === 'PH' ? '59' : ['FT8', 'FT4'].includes(modeId) ? '' : '599';
}

function clearExchange() {
  F.cls.value = ''; F.section.value = '';
  for (const el of Object.values(G)) el.value = '';
  fillRst();
}

// Put the usual report in both boxes, unless the operator typed another one.
function fillRst() {
  if (S.editing) return;
  S.rstMode = F.mode.value;
  for (const el of [G.rst_sent, G.rst_rcvd]) if (['', '59', '599'].includes(el.value)) el.value = usualRst(F.mode.value);
}

function modeGroup(modeId) {
  const m = S.static.modes.find((x) => x.id === modeId);
  return m ? m.group : 'PH';
}

function allSections() {
  return S.static.divisions.flatMap((d) => d.sections.map(([code, name]) => ({ code, name, division: d.name })));
}

function sectionHints(text) {
  const t = text.trim().toUpperCase();
  if (!t) return [];
  const secs = allSections();
  const byCode = secs.filter((s) => s.code.startsWith(t));
  const byName = secs.filter((s) => !s.code.startsWith(t) && s.name.toUpperCase().includes(t));
  const out = [...byCode, ...byName];
  if ('DX'.startsWith(t)) out.push({ code: 'DX', name: S.static.contest === 'WFD' ? 'Outside US/Canada/Mexico' : 'Outside US/Canada' });
  if (S.static.contest === 'WFD' && 'MX'.startsWith(t)) out.push({ code: 'MX', name: 'Mexico' });
  return out.slice(0, 8);
}

function setStatus(text, kind = '', fromCheck = false) {
  S.statusFromCheck = fromCheck;
  const el = $('status');
  el.textContent = text;
  el.className = 'status ' + kind;
}

function utc(iso) {
  return iso ? iso.slice(11, 16) + 'z' : '';
}

// ---- rendering ----------------------------------------------------------
function renderHeader() {
  const { event, station, stats } = S.state;
  const wfd = S.static.scoring === 'objectives';
  const general = S.static.general;
  $('eventSummary').textContent = S.static.pota ? `${event.call} · ${event.parks.join(' ')}` : general ? `${event.call || '—'} · ${event.name}` : `${event.call || '—'} ${event.class} ${event.section}` + (!wfd && event.gotaCall ? ` · GOTA ${event.gotaCall}` : '');
  $('eventSummary').title = general ? event.name : `${S.static.contestName} ${event.year}`;
  const role = station.role === 'gota' ? 'GOTA' : station.role === 'vhf' ? 'Free VHF' : 'Main';
  $('stationSummary').textContent = general ? (station.name || 'Unnamed station') : `${wfd ? `WFD ${event.year} · ` : ''}${station.name || 'Unnamed station'} · ${wfd && station.role === 'gota' ? 'Main' : role}`;
  renderOperator();
  const sc = stats.score;
  $('scoreSummary').innerHTML = `<div class="stat"><span>QSOs</span><b>${sc.qsos}</b></div>`
    + (S.static.pota ? `<div class="stat" title="Contacts that count today (UTC). ${stats.pota.needed} in one UTC day activate the park."><span>Today</span><b>${stats.pota.today.counted}/${stats.pota.needed}</b><i>${stats.pota.p2p} park to park</i></div>`
      : general ? `<div class="stat"><span>States</span><b>${workedStates()}</b></div>` : `<div class="stat"><span>Score</span><b>${sc.total}</b></div>`)
    + `<div class="stat" title="QSOs in the last 10 minutes x 6, and in the last 60 minutes"><span>Rate /h</span><b>${stats.rate.perHourFrom10}</b><i>${stats.rate.last60} last hr</i></div>`;
}

function renderParked() {
  const now = Date.now();
  $('parkedList').innerHTML = S.state.parked.map((p) => {
    const mins = Math.floor((now - p.parked_at) / 60000);
    return `<span class="parked-chip" data-slot="${p.slot}"><span class="n">${p.slot}</span>${esc(p.call)}<span class="age">${mins}m</span></span>`;
  }).join('') || '<span class="muted">none</span>';
}

function renderLog() {
  const rows = S.logFind ? (S.found || []) : S.state.recent;
  S.logRows = rows;
  $('logFindCount').textContent = S.logFind ? `${rows.length}${rows.length === 300 ? '+' : ''} found` : '';
  $('logCount').textContent = `(${S.state.stats.score.qsos} QSOs${S.state.stats.score.dupes ? `, ${S.state.stats.score.dupes} dupes` : ''})`;
  const general = S.static.general;
  $('logHead').innerHTML = `<tr><th>UTC</th><th>Call</th>${general ? `<th>Name</th><th>State</th>${S.static.pota ? '<th>Park</th>' : ''}` : '<th>Cl</th><th>Sec</th>'}<th>Band</th><th>Mode</th><th>Op</th><th></th></tr>`;
  if (general) {
    // Special events run for days, so the date shows too.
    const repeats = new Set(S.static.pota ? S.state.stats.pota.repeats : []);
    $('logBody').innerHTML = rows.map((q) => `
    <tr data-id="${esc(q.id)}" class="${repeats.has(q.id) ? 'dupe' : ''}" title="${esc([repeats.has(q.id) && 'Repeat: POTA counts it once a day per band, mode and park', q.rst_sent && `Sent ${q.rst_sent}`, q.rst_rcvd && `rcvd ${q.rst_rcvd}`, q.qth, q.grid, q.notes].filter(Boolean).join(' · '))}">
      <td class="when"><span class="muted">${esc(q.ts.slice(5, 10))}</span> ${utc(q.ts)}</td><td>${esc(q.call)}</td><td>${esc(q.name)}</td><td>${esc(q.state)}</td>${S.static.pota ? `<td>${q.their_parks.split(',').map((p) => `<span class="park-no">${esc(p)}</span>`).join(' ')}</td>` : ''}
      <td>${esc(q.band)}</td><td>${esc(q.mode)}</td><td>${esc(q.operator)}</td>
      <td><button class="del" data-del="${esc(q.id)}" title="Delete">✕</button></td>
    </tr>`).join('');
    return;
  }
  $('logBody').innerHTML = rows.map((q) => `
    <tr data-id="${esc(q.id)}" class="${q.dupe ? 'dupe' : ''}" title="${q.dupe ? 'Dupe: scores zero' : ''}">
      <td>${utc(q.ts)}</td><td>${esc(q.call)}</td><td>${esc(q.class)}</td><td>${esc(q.section)}</td>
      <td>${esc(q.band)}</td><td>${esc(q.mode)}</td><td>${esc(q.operator)}</td>
      <td><button class="del" data-del="${esc(q.id)}" title="Delete">✕</button></td>
    </tr>`).join('');
}

function renderSections(flash = new Set()) {
  const worked = new Set(S.state.stats.sectionsWorked);
  const neededOnly = $('neededOnly').checked;
  const total = allSections().length;
  const workedCount = allSections().filter((s) => worked.has(s.code)).length;
  $('sectionsCount').textContent = `${workedCount} of ${total} worked, ${total - workedCount} needed`;
  $('sectionsGrid').innerHTML = S.static.divisions.map((d) => {
    const secs = d.sections.filter(([code]) => !neededOnly || !worked.has(code));
    if (!secs.length) return '';
    return `<div class="division"><h4>${esc(d.name)}</h4><div class="secs">${secs.map(([code, name]) =>
      `<span class="sec ${worked.has(code) ? 'worked' : ''} ${flash.has(code) ? 'flash' : ''}" title="${esc(name)}${S.state.stats.sectionCounts[code] ? ` · ${S.state.stats.sectionCounts[code]} QSOs` : ''}">${code}</span>`).join('')}</div></div>`;
  }).join('');
}

function stateCodes() {
  return S.static.stateGroups.flatMap((g) => g.states.map(([code]) => code));
}

function workedStates() {
  return stateCodes().filter((c) => S.state.stats.states[c]).length;
}

// General logging: states and provinces worked, and whatever else was typed (countries).
function renderStates() {
  if (!S.static.general) return;
  const counts = S.state.stats.states;
  const codes = new Set(stateCodes());
  const others = Object.keys(counts).filter((k) => !codes.has(k)).sort();
  $('statesCount').textContent = `${workedStates()} of ${codes.size} states and provinces worked${others.length ? `, ${others.length} other` : ''}`;
  const box = (code, name) => `<span class="sec ${counts[code] ? 'worked' : ''}" title="${esc(name)}">${esc(code)}${counts[code] ? `<i>${counts[code]}</i>` : ''}</span>`;
  const groups = S.static.stateGroups.map((g) => [g.name, g.states]);
  if (others.length) groups.push(['Everywhere else', others.map((k) => [k, k])]);
  $('statesGrid').innerHTML = groups.map(([name, list]) => `<div class="division"><h4>${esc(name)}</h4><div class="secs">${list.map(([c, n]) => box(c, n)).join('')}</div></div>`).join('');
}

function renderMatrix() {
  const { matrix } = S.state.stats;
  const groups = ['PH', 'CW', 'DG'];
  const cur = { band: S.state.station.band, group: modeGroup(S.state.station.mode) };
  const totals = { PH: 0, CW: 0, DG: 0 };
  let body = '';
  for (const band of S.static.bands.map((b) => b.id)) {
    const row = matrix[band];
    const sum = groups.reduce((a, g) => a + row[g], 0);
    groups.forEach((g) => { totals[g] += row[g]; });
    body += `<tr><td>${band}</td>${groups.map((g) => `<td class="${row[g] ? '' : 'zero'} ${band === cur.band && g === cur.group ? 'current' : ''}">${row[g]}</td>`).join('')}<td>${sum}</td></tr>`;
  }
  const all = groups.reduce((a, g) => a + totals[g], 0);
  $('matrix').innerHTML = `<thead><tr><th>Band</th><th>Phone</th><th>CW</th><th>Digital</th><th>Total</th></tr></thead><tbody>${body}<tr class="total"><td>Total</td>${groups.map((g) => `<td>${totals[g]}</td>`).join('')}<td>${all}</td></tr></tbody>`;
  const ops = Object.entries(S.state.stats.operators).sort((a, b) => b[1] - a[1]);
  $('operators').innerHTML = ops.map(([op, n]) => `<span class="chip">${esc(op)} ${n}</span>`).join('') || '<span class="muted">No operators yet</span>';
}

// Parks on the Air: today's progress, and every UTC day at this park.
function renderPota() {
  const p = S.state.stats.pota;
  const left = p.needed - p.today.counted;
  $('potaGoal').textContent = left > 0
    ? `${p.today.counted} of ${p.needed} contacts today. ${left} more before 0000 UTC to activate the park.`
    : `✓ Park activated today with ${p.today.counted} contacts.`;
  $('potaGoal').classList.toggle('done', left <= 0);
  $('potaDays').innerHTML = p.days.length ? `<table><tr><th>UTC day</th><th>Count</th><th>Park to park</th><th>Repeats</th><th></th></tr>${[...p.days].reverse().map((d) => `
    <tr><td>${esc(d.date)}</td><td>${d.counted}</td><td>${d.p2p}</td><td>${d.repeats}</td><td>${d.counted >= p.needed ? '✓ Activated' : `${p.needed - d.counted} short`}</td></tr>`).join('')}</table>` : '';
}

function renderScore() {
  const sc = S.state.stats.score;
  const pts = S.static.pointsByModeGroup;
  const wfd = S.static.scoring === 'objectives';
  if (S.static.general) {
    $('scoreDetail').innerHTML = `<table>
    <tr><td>Phone QSOs</td><td>${sc.byModeGroup.PH}</td></tr>
    <tr><td>CW QSOs</td><td>${sc.byModeGroup.CW}</td></tr>
    <tr><td>Digital QSOs</td><td>${sc.byModeGroup.DG}</td></tr>
    <tr class="total"><td>QSOs</td><td>${sc.qsos}</td></tr>
    <tr><td>States and provinces</td><td>${workedStates()}</td></tr>
  </table>`;
    if (S.static.pota) renderPota();
    return;
  }
  if (wfd) {
    $('scoreDetail').innerHTML = `<table>
    <tr><td>Phone QSOs</td><td>${sc.byModeGroup.PH}</td><td>× ${pts.PH}</td></tr>
    <tr><td>CW QSOs</td><td>${sc.byModeGroup.CW}</td><td>× ${pts.CW}</td></tr>
    <tr><td>Digital QSOs</td><td>${sc.byModeGroup.DG}</td><td>× ${pts.DG}</td></tr>
    <tr><td>QSO points</td><td>${sc.qsoPoints}</td><td></td></tr>
    <tr><td>Objectives</td><td>× ${sc.multiplier}</td><td class="muted">${sc.om} from objectives, + 1</td></tr>
    <tr class="total"><td>Claimed score</td><td>${sc.total}</td><td></td></tr>
    <tr><td class="muted">Bands with 3+ QSOs</td><td class="muted">${sc.bandsWith3}</td><td class="muted">6 and 12 earn objectives</td></tr>
    <tr><td class="muted">Dupes (not scored)</td><td class="muted">${sc.dupes}</td><td></td></tr>
    ${sc.bannedQsos ? `<tr><td class="muted">FT8/FT4 (not allowed)</td><td class="muted">${sc.bannedQsos}</td><td></td></tr>` : ''}
  </table>`;
  } else $('scoreDetail').innerHTML = `<table>
    <tr><td>Phone QSOs</td><td>${sc.byModeGroup.PH}</td><td>× ${pts.PH}</td></tr>
    <tr><td>CW QSOs</td><td>${sc.byModeGroup.CW}</td><td>× ${pts.CW}</td></tr>
    <tr><td>Digital QSOs</td><td>${sc.byModeGroup.DG}</td><td>× ${pts.DG}</td></tr>
    <tr><td>QSO points</td><td>${sc.qsoPoints}</td><td></td></tr>
    <tr><td>Power multiplier</td><td>× ${sc.multiplier}</td><td class="muted">${esc(sc.powerLabel)}</td></tr>
    <tr><td>Bonus points</td><td>${sc.bonus}</td><td></td></tr>
    <tr><td>GOTA bonus</td><td>${sc.gotaBonus}</td><td class="muted">${sc.gotaQsos} GOTA QSOs × 5</td></tr>
    <tr class="total"><td>Claimed score</td><td>${sc.total}</td><td></td></tr>
    <tr><td class="muted">Dupes (not scored)</td><td class="muted">${sc.dupes}</td><td></td></tr>
  </table>`;
  $('bonusHead').textContent = wfd ? 'Objectives' : 'Bonus checklist';
  $('bonusHelp').textContent = wfd
    ? 'Objectives multiply the QSO points. The first four are worked out from the log; tick the rest when done and write where the proof is. Shared by every station.'
    : 'Tick a bonus when it is done and write where the proof is (photo, radiogram, sign-in sheet). Shared by every station. Greyed bonuses don\'t apply to your class.';
  const locked = isLocked();
  $('scoreLock').classList.toggle('hidden', !locked);
  $('bonusList').classList.toggle('locked', locked);
  for (const el of document.querySelectorAll('#bonusList [data-bonus], #bonusList [data-note]')) {
    const derived = el.dataset.bonus && S.static.bonuses.find((b) => b.id === el.dataset.bonus)?.derived;
    el.disabled = locked || Boolean(derived);
  }
  for (const b of S.static.bonuses) {
    const el = document.querySelector(`[data-bonus="${b.id}"]`);
    if (!el || document.activeElement === el) continue;
    const v = S.state.claims[b.id];
    if (el.type === 'checkbox') el.checked = Boolean(v);
    else el.value = v || '';
  }
  for (const b of S.state.bonusChecklist) {
    const row = document.querySelector(`[data-row="${b.id}"]`);
    if (!row) continue;
    row.classList.toggle('na', !b.applies);
    row.classList.toggle('claimed', b.claimed);
    row.classList.toggle('noproof', b.needsProof);
    row.querySelector('.na-tag').textContent = b.applies ? (b.claimed ? `+${b.points}` : '') : `not for class ${S.state.event.class}`;
    const note = row.querySelector('[data-note]');
    if (document.activeElement !== note) note.value = b.note;
    if (b.derived) {
      row.querySelector('[data-bonus]').checked = b.claimed;
      row.querySelector('.na-tag').textContent = b.claimed ? `done, from the log (×${b.om})` : 'from the log';
    } else if (b.implied) {
      row.querySelector('[data-bonus]').checked = true;
      row.querySelector('.na-tag').textContent = `×${b.om}, comes with 100% alternative power`;
    } else if (b.om) row.querySelector('.na-tag').textContent = b.claimed ? `×${b.om}` : '';
  }
}

function isLocked() {
  const { auth } = S.state;
  return auth.hasPassword && !auth.unlocked;
}

// Setup is split into pages with a list on the left. Locked pages show the
// unlock box instead of their settings until the password is entered.
function showSetupPage(name) {
  const pages = [...document.querySelectorAll('.spage')];
  const page = pages.find((p) => p.dataset.page === name) || pages[0];
  S.setupPage = page.dataset.page;
  const lockedPage = page.hasAttribute('data-locked') && S.state && isLocked();
  pages.forEach((p) => p.classList.toggle('hidden', p !== page || lockedPage));
  $('setupLock').classList.toggle('hidden', !lockedPage);
  if (lockedPage) $('setupLock').querySelector('h3').textContent = `${page.querySelector('.spage-title').firstChild.textContent.trim()} is locked`;
  document.querySelectorAll('#setupNav [data-spage]').forEach((b) => b.classList.toggle('active', b.dataset.spage === S.setupPage));
  if (S.state && S.setupPage === 'print') renderPrint().catch((err) => setStatus(err.message, 'bad'));
}

function renderSetup() {
  const { event, station } = S.state;
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v ?? ''; };
  if (document.activeElement !== $('sEventType')) {
    $('sEventType').innerHTML = S.state.eventChoices.map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join('');
    $('sEventType').value = S.state.eventId;
  }
  $('eventCounts').textContent = S.state.eventChoices.filter((c) => c.qsos).map((c) => `${c.label.replace(/ \([^()]*\)$/, '')}: ${c.qsos} QSOs`).join(' · ');
  if (S.static.general) set('sEventName', event.name);
  if (S.static.pota) set('sParks', event.parks.join(' '));
  set('sCall', event.call); set('sGota', event.gotaCall); set('sClass', event.class);
  set('sSection', event.section); set('sPower', event.power); set('sClub', event.club);
  set('sStationName', station.name); set('sRole', station.role);
  const { auth } = S.state;
  const locked = isLocked();
  showSetupPage(S.setupPage);
  const mins = auth.until ? Math.max(1, Math.ceil((auth.until - Date.now()) / 60000)) : 0;
  $('lockBar').className = 'lockbar ' + (!auth.hasPassword ? 'open' : locked ? 'locked' : 'unlocked');
  $('lockBar').innerHTML = !auth.hasPassword
    ? '<b>⚠ No settings password.</b> <span>Anyone can change the event, the shared messages and the score. Set one before Field Day.</span> <button data-spage-go="password">Set a password</button>'
    : locked
      ? '<b>🔒 Locked.</b> <span>Anyone can change radio, phone messages and WSJT-X, and print. The rest, and the bonus claims on the Score tab, need the settings password.</span>'
      : `<b>🔓 Unlocked</b> <span>on this station. Locks again ${mins} min after the last change.</span> <button id="btnLockBar">Lock now</button>`;
  document.querySelectorAll('#setupNav [data-spage]').forEach((b) => b.classList.toggle('locked', locked && Boolean(document.querySelector(`.spage[data-page="${b.dataset.spage}"][data-locked]`))));
  $('navLockedHead').textContent = locked ? '🔒 Needs the password' : auth.hasPassword ? '🔓 Needs the password' : 'Event and shared';
  const flags = {
    event: S.static.general ? '' : !event.call || !event.class || !event.section ? 'Missing call, class or section' : '',
    operators: S.state.operators.length ? '' : 'No operators yet',
    network: S.state.network && !S.state.network.keySet ? 'No event key' : '',
    password: auth.hasPassword ? '' : 'No password set',
  };
  document.querySelectorAll('#setupNav [data-flag]').forEach((f) => {
    const t = flags[f.dataset.flag] || '';
    f.textContent = t ? '⚠' : '';
    f.title = t;
  });
  $('pwState').textContent = auth.hasPassword
    ? 'A settings password is set. Setup locks again 15 minutes after the last change.'
    : 'No password yet: anyone can change setup. Set one before Field Day.';
  $('btnClearPw').classList.toggle('hidden', !auth.hasPassword);
  $('btnLockNow').classList.toggle('hidden', !auth.hasPassword);
  $('opAdmin').innerHTML = S.state.operators.map((o) =>
    `<span class="chip">${esc(o.call)}${o.name ? ` ${esc(o.name)}` : ''} (${esc(S.static.licenseNames[o.license] || '?')})<button data-rmop="${esc(o.call)}" title="Remove">✕</button></span>`).join('')
    || '<span class="muted">No operators yet. Add them from the operator menu in the top bar.</span>';
  $('backupDir').textContent = S.state.backupDir;
  const lb = S.state.lastBackup;
  $('lastBackup').textContent = !lb ? 'No backup yet this session.' : lb.error ? `Last backup failed: ${lb.error}` : `Last backup ${new Date(lb.at).toLocaleTimeString()} → ${lb.file}`;
}

function renderMap() {
  if (!S.map) return;
  for (const layer of S.mapLayers) layer.setStyle(shapeStyle);
}

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// Each map feature is one section, except Ontario, which holds four.
function featureSections(f) {
  return f.properties.sections || [f.properties.code];
}

function shapeStyle(f) {
  const secs = featureSections(f);
  const worked = new Set(S.state.stats.sectionsWorked);
  const n = secs.filter((s) => worked.has(s)).length;
  if (n === 0) return { fillColor: cssVar('--map-none'), fillOpacity: 1, color: cssVar('--map-none-line'), weight: 1 };
  if (n === secs.length) return { fillColor: cssVar('--map-all'), fillOpacity: 1, color: cssVar('--map-all-line'), weight: 1.5 };
  return { fillColor: cssVar('--map-part'), fillOpacity: 1, color: cssVar('--map-part-line'), weight: 1.5 };
}

function shapeTooltip(f) {
  const worked = new Set(S.state.stats.sectionsWorked);
  const counts = S.state.stats.sectionCounts;
  return featureSections(f).map((s) => {
    const name = allSections().find((x) => x.code === s)?.name || s;
    return `${worked.has(s) ? '✓' : '·'} <b>${s}</b> ${esc(name)}${counts[s] ? ` (${counts[s]})` : ''}`;
  }).join('<br>');
}

function applyTheme(theme) {
  const t = theme === 'dark' ? 'dark' : 'light';
  if (document.documentElement.dataset.theme !== t) {
    document.documentElement.dataset.theme = t;
    $('btnTheme').textContent = t === 'dark' ? 'Day' : 'Night';
    renderMap();
  }
}

async function initMap() {
  if (S.map) { S.map.invalidateSize(); return; }
  const geo = await call(api.getGeo());
  S.map = L.map('map', { attributionControl: false, zoomSnap: 0.25 });
  const layer = L.geoJSON(geo, {
    style: shapeStyle,
    onEachFeature: (f, l) => l.bindTooltip(() => shapeTooltip(f), { sticky: true }),
  }).addTo(S.map);
  S.mapLayers.push(layer);
  S.map.fitBounds([[24, -126], [58, -58]]);
}

// ---- operator ------------------------------------------------------------
function currentOperator() {
  return S.state.operators.find((o) => o.call === S.state.station.operator) || null;
}

function renderOperator() {
  const call = S.state.station.operator;
  const op = currentOperator();
  $('opCall').textContent = call || 'Pick operator';
  $('opInfo').textContent = op ? [op.name, S.static.licenseNames[op.license]].filter(Boolean).join(' · ') : '';
  $('btnOperator').classList.toggle('none', !call);
  $('opList').innerHTML = S.state.operators.map((o, i) => `
    <button data-op="${esc(o.call)}" class="${o.call === call ? 'current' : ''}">
      <span class="num">${i < 9 ? i + 1 : ''}</span>${esc(o.call)} <span>${esc(o.name)}</span>
      <span class="lic">${esc(S.static.licenseNames[o.license] || '')}</span></button>`).join('')
    || '<span class="muted">No operators yet. Add one below.</span>';
}

function toggleOpMenu(open = $('opMenu').classList.contains('hidden')) {
  $('opMenu').classList.toggle('hidden', !open);
  if (open) {
    const r = $('btnOperator').getBoundingClientRect();
    $('opMenu').style.top = `${r.bottom + 4}px`;
    $('opMenu').style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - $('opMenu').offsetWidth - 4))}px`;
    document.querySelector('.topbar').scrollLeft = 0;
    const cur = $('opList').querySelector('.current') || $('opList').querySelector('button');
    (cur || $('opNewCall')).focus();
  }
}

async function pickOperator(callsign) {
  await call(api.setStation({ operator: callsign }));
  toggleOpMenu(false);
  await refresh();
  setStatus(`Operator is now ${callsign}`, 'good');
  checkFreq();
  F.call.focus();
}

// ---- clock ---------------------------------------------------------------
function tickClock() {
  const d = new Date();
  $('clockUtc').textContent = d.toISOString().slice(11, 19) + 'z';
  $('clockLocal').textContent = `${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} local · ${d.toISOString().slice(0, 10)} UTC`;
}

// ---- frequency and band plan --------------------------------------------
async function checkFreq() {
  const khz = F.freq.value.trim();
  if (!khz) { $('freqStatus').textContent = ''; renderBandPlan(); return; }
  const res = await call(api.checkFreq(Number(khz), F.band.value, modeGroup(F.mode.value)));
  if (res.band && res.band !== F.band.value) {
    // Typing a frequency picks its band.
    F.band.value = res.band;
    if (!S.editing) await call(api.setStation({ band: res.band }));
    return checkFreq();
  }
  const p = res.problems;
  $('freqStatus').textContent = p.map((x) => x.text).join(' · ');
  $('freqStatus').className = 'status ' + (p.some((x) => x.level === 'error') ? 'bad' : 'warn');
  renderBandPlan();
}

function renderBandPlan() {
  const band = S.bpBand || F.band.value;
  $('bpBands').innerHTML = S.static.bands.map((b) => `<button data-bp="${b.id}" class="${b.id === band ? 'active' : ''}">${b.id}</button>`).join('');
  const segs = S.static.bandPlan[band] || [];
  const khz = Number(F.freq.value) || null;
  const lic = currentOperator()?.license;
  const names = S.static.licenseNames;
  const mhz = (k) => (k / 1000).toFixed(k % 1000 ? 3 : 1);
  const rows = segs.map((sg) => {
    const here = khz && khz >= sg.lo && khz < sg.hi;
    const who = ['E', 'A', 'G', 'T'].map((c) => {
      const has = sg.classes.includes(c) || (sg.cwOnly || '').includes(c);
      const label = names[c] + ((sg.cwOnly || '').includes(c) && !sg.classes.includes(c) ? ' (CW)' : '');
      return `<span class="${has ? '' : 'no'}">${label}</span>`;
    }).join(' ');
    const mine = lic ? (sg.classes.includes(lic) || (sg.cwOnly || '').includes(lic) ? 'Yes' + ((sg.cwOnly || '').includes(lic) && !sg.classes.includes(lic) ? ', CW only' : '') : 'No') : '';
    return `<tr class="${here ? 'here' : ''}"><td class="mono">${mhz(sg.lo)} – ${mhz(sg.hi)}</td><td>${esc(sg.use)}</td><td>${who}</td>${lic ? `<td>${mine}</td>` : ''}</tr>`;
  }).join('');
  const common = (S.static.common[band] || []).map((c) => `<span class="chip">${(c.khz / 1000).toFixed(3)} ${esc(c.label)}</span>`).join(' ');
  $('bandPlan').innerHTML = `<table class="bandplan"><thead><tr><th>MHz</th><th>Use</th><th>Who</th>${lic ? `<th>${esc(currentOperator().call)}</th>` : ''}</tr></thead><tbody>${rows}</tbody></table>`
    + (common ? `<h3>Common frequencies</h3><div class="chips">${common}</div>` : '');
}

// ---- network --------------------------------------------------------------
function ago(ms) {
  if (!ms) return 'never';
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

// ---- ready check ---------------------------------------------------------
const READY_ICON = { ok: '✓', warn: '⚠', bad: '✗', unknown: '' };
let readyTimer = null;
let readyAsk = 0;

function readyShown() {
  return !$('tab-ready').classList.contains('hidden');
}

// Asks every station, so it only runs while the tab is open.
async function loadReady(ask = api.getReady) {
  clearTimeout(readyTimer);
  const mine = ++readyAsk; // a slower, older answer must not replace a newer one
  try {
    const r = await call(ask());
    if (mine !== readyAsk) return;
    renderReady(r);
  } catch (err) {
    if (mine !== readyAsk) return;
    $('readyAt').textContent = `Could not check: ${err.message}`;
  }
  clearTimeout(readyTimer);
  if (readyShown()) readyTimer = setTimeout(() => { if (readyShown()) loadReady(); }, 5000);
}

function renderReady(r) {
  const things = (n) => `${n} thing${n === 1 ? '' : 's'}`;
  const head = r.state === 'bad' ? `Not ready: ${things(r.bad)} to fix${r.warn ? `, ${r.warn} to look at` : ''}`
    : r.state === 'warn' ? `Nothing broken, ${things(r.warn)} to look at` : 'Ready: everything checks out';
  $('readyHead').className = `ready-head ${r.state}`;
  $('readyHead').innerHTML = `<b>${READY_ICON[r.state]} ${esc(head)}</b><span>${r.on} of ${r.stations.length} station${r.stations.length === 1 ? '' : 's'} on · ${esc(r.event)}</span>`;
  $('readyAt').textContent = `Checked ${new Date(r.at).toLocaleTimeString()}. Updates by itself while this tab is open.`;
  $('readyTable').innerHTML = `<table class="peers ready"><thead><tr><th>Station</th>${r.checks.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${r.stations.map((s) => `
    <tr><td><b>${esc(s.name)}</b>${s.self ? ' <span class="muted small">this one</span>' : ''}${s.on ? '' : `<br><span class="muted small">${s.lastSeen ? `last heard ${esc(ago(s.lastSeen))}` : 'not heard'}</span> <button class="ready-rm" data-ready-rm="${esc(s.id)}" title="Take it off this list until it comes back">Remove</button>`}</td>
    ${r.checks.map((c) => { const k = s.checks[c.id]; return `<td class="rc ${k.state}"><span class="ri">${READY_ICON[k.state]}</span> ${esc(k.text)}</td>`; }).join('')}</tr>`).join('')}</tbody></table>`;
  const everyone = r.on > 1 ? r.on : Infinity;
  const who = (t) => (!t.stations.length ? '' : `<b>${t.check !== 'on' && t.stations.length === everyone ? 'Every station' : esc(t.stations.join(', '))}:</b> `);
  // Event, password and dashboard are shared, so they can be fixed from here.
  const canFix = (t) => t.page && (t.self || !t.stations.length || ['event', 'password', 'dashboard'].includes(t.page));
  const list = (state, title) => {
    const items = r.todo.filter((t) => t.state === state);
    return items.length ? `<h3>${title}</h3><ul class="ready-todo">${items.map((t) => `<li class="${state}"><span class="ri">${READY_ICON[state]}</span><span>${who(t)}${esc(t.text)}</span>${canFix(t) ? `<button data-ready-go="${esc(t.page)}">Open in Setup</button>` : ''}</li>`).join('')}</ul>` : '';
  };
  $('readyTodo').innerHTML = list('bad', 'Fix before the event') + list('warn', 'Worth a look');
}

// ---- log check -----------------------------------------------------------
const CHECK_KINDS = [
  ['call', 'Odd callsigns'], ['section', 'One station, different sections'], ['class', 'One station, different classes'],
  ['similar', 'Almost the same callsign'], ['place', "Section doesn't fit the callsign"], ['transmitters', 'Very big classes'],
  ['freq', "Frequency doesn't fit the band"], ['own', 'Our own callsign'], ['time', 'Outside the event'],
];

function shown(id) {
  return !$(id).classList.contains('hidden');
}

// Reads the whole log, so it only runs while something that shows it is open.
async function loadCheck(ask = api.getLogCheck) {
  if (S.static.general || !['tab-check', 'tab-score', 'tab-setup'].some(shown)) return;
  const r = await call(ask());
  const key = JSON.stringify(r);
  if (key === S.checkKey) return; // leave the page alone while someone reads it
  S.checkKey = key;
  S.check = r;
  renderCheck(r);
}

function renderCheck(r) {
  const n = r.open.length;
  const things = `${n} thing${n === 1 ? '' : 's'} to look at`;
  const state = n || !r.contacts ? 'warn' : 'ok';
  const head = !r.contacts ? 'Nothing logged yet' : n ? things : 'No likely mistakes found';
  $('checkHead').className = `ready-head ${state}`;
  $('checkHead').innerHTML = `<b>${READY_ICON[state]} ${head}</b><span>${r.contacts} contact${r.contacts === 1 ? '' : 's'} checked${r.accepted.length ? ` · ${r.accepted.length} marked as right` : ''}</span>`;
  for (const el of document.querySelectorAll('[data-check-line]')) {
    el.classList.toggle('hidden', !r.contacts);
    el.innerHTML = n ? `<b class="warn">⚠ Log check: ${things} before you submit.</b> <button data-check-open>Open Log check</button>` : '<b class="good">✓ Log check: no likely mistakes found.</b>';
  }
  const date = (q) => `${q.ts.slice(5, 10)} ${utc(q.ts)}`;
  const contacts = (f) => `<table class="log check-qsos"><tbody>${f.qsos.map((q) => `
    <tr><td class="when">${date(q)}</td><td>${esc(q.call)}</td><td>${esc(q.class)}</td><td>${esc(q.section)}</td><td>${esc(q.band)}</td><td>${esc(q.mode)}</td><td>${esc(q.operator)}</td><td>${esc(q.station_name)}</td>
    <td class="acts"><button data-check-edit="${esc(q.id)}" data-field="${esc(f.field)}">Edit</button> <button data-check-del="${esc(q.id)}">Delete</button></td></tr>`).join('')}</tbody></table>${f.total > f.qsos.length ? `<p class="muted small">and ${f.total - f.qsos.length} more</p>` : ''}`;
  $('checkList').innerHTML = CHECK_KINDS.map(([kind, title]) => {
    const items = r.open.filter((f) => f.kind === kind);
    return items.length ? `<h3>${esc(title)} <span class="muted small">${items.length}</span></h3>${items.map((f) => `
      <div class="check-item"><div class="check-what"><span><b>${esc(f.title)}</b> ${esc(f.text)}</span><button data-check-ok="${esc(f.key)}">Looks right</button></div>${contacts(f)}</div>`).join('')}` : '';
  }).join('');
  $('checkOk').innerHTML = r.accepted.length ? `<h3>Marked as right <span class="muted small">${r.accepted.length}</span></h3><ul class="ready-todo">${r.accepted.map((f) =>
    `<li><span><b>${esc(f.title)}</b> ${esc(f.text)}</span><button data-check-undo="${esc(f.key)}">Check again</button></li>`).join('')}</ul>` : '';
}

function renderNetwork() {
  const n = S.state.network;
  const online = n.peers.filter((p) => p.online).length;
  const up = n.upload || {};
  $('dashSkipped').classList.toggle('hidden', !n.dashboardSkipped);
  const dash = up.state === 'ok' ? 'Dash ✓' : up.state === 'error' ? 'Dash ✗' : 'Dash off';
  const badge = $('netBadge');
  badge.textContent = !n.keySet ? 'LAN: no event key' : `LAN ${online}/${n.peers.length} · ${dash}`;
  badge.className = 'netbadge ' + (!n.keySet ? 'bad' : n.warnings.length || up.state === 'error' || n.peers.some((p) => !p.online) ? 'warn' : 'ok');
  badge.title = n.warnings.map((w) => w.text).join('\n');
  const bandWarn = n.warnings.find((w) => w.kind === 'band');
  $('bandWarn').textContent = bandWarn ? `⚠ ${bandWarn.text}` : '';
  $('bandWarn').classList.toggle('hidden', !bandWarn);
  F.band.classList.toggle('field-error', Boolean(bandWarn));
  F.mode.classList.toggle('field-error', Boolean(bandWarn));

  $('netWarnings').innerHTML = (!n.keySet ? ['Set the event key in Setup › Network so this station can sync.'] : []).concat(n.warnings.map((w) => w.text))
    .map((w) => `<div class="warnbox">${esc(w)}</div>`).join('');
  const full = !n.locked;
  $('netAdmin').classList.toggle('hidden', !full);
  $('netLockedNote').classList.toggle('hidden', full);
  const tablets = n.tablets.map((t) => `
      <tr><td><span class="dot on"></span>${esc(t.name)} <span class="muted">tablet, through ${esc(t.via)}</span></td><td class="mono">${esc(t.operator)}</td><td class="mono">${esc(t.band)} ${esc(t.mode)}</td><td>now</td>${full ? '<td></td>' : ''}</tr>`).join('');
  $('peerTable').innerHTML = n.peers.length || tablets
    ? `<table class="peers"><thead><tr><th>Station</th><th>Operator</th><th>Band / mode</th><th>Last heard</th>${full ? '<th>Address</th>' : ''}</tr></thead><tbody>${n.peers.map((p) => `
      <tr><td><span class="dot ${p.online ? 'on' : 'off'}"></span>${esc(p.name || '(unnamed)')}${p.role && p.role !== 'main' ? ` <span class="muted">${esc(p.role.toUpperCase())}</span>` : ''}</td>
      <td class="mono">${esc(p.operator)}</td><td class="mono">${esc(p.band)} ${esc(p.mode)}</td>
      <td>${p.online ? 'now' : esc(ago(p.lastSeen))}${full && p.lastError && !p.online ? ` <span class="muted">(${esc(p.lastError)})</span>` : ''}</td>
      ${full ? `<td class="mono">${esc(p.address)}:${p.port}</td>` : ''}</tr>`).join('')}${tablets}</tbody></table>`
    : `<p class="muted">No other stations found yet.${full ? ' Check that every station has the same event key and is on the same wifi.' : ' Ask whoever set up the network.'}</p>`;
  if (!full) {
    $('uploadState').innerHTML = `<div>${!n.dashboardOn ? 'Off' : up.state === 'ok' ? 'Connected' : up.state === 'error' ? 'Not reaching the dashboard right now. QSOs wait and go up later.' : 'Waiting'}</div>`;
    $('nAdmin').checked = true;
    return;
  }
  $('netSelf').textContent = `This station listens on port ${n.port ?? '—'}${n.keyId ? ` · event key id ${n.keyId}` : ''}. Logging never waits for the network.`;
  const lines = n.dashboardSkipped
    ? ['Off for this log. The public dashboard keeps showing the last event.']
    : !n.dashboardUrl || !n.dashboardSecretSet
    ? ['Dashboard uploads are off: set the Worker URL and ingest secret in Setup › Public dashboard.']
    : [
      `Status: ${up.state === 'ok' ? 'connected' : up.state === 'error' ? 'not reaching the dashboard' : 'waiting'}`,
      `Last upload: ${ago(up.lastOk)}`,
      `Changes waiting to upload: ${up.pending ?? 0}`,
      up.lastError ? `Last error: ${up.lastError}` : '',
    ].filter(Boolean);
  $('uploadState').innerHTML = lines.map((l) => `<div>${esc(l)}</div>`).join('');
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v ?? ''; };
  set('nKey', n.eventKey); set('nPeers', (n.manualPeers || []).join(' ')); set('dUrl', n.dashboardUrl);
  $('nKey').placeholder = n.keySet && !n.eventKey ? '(set, hidden)' : 'Same on every station';
  const ad = n.admin || {};
  $('nAdmin').checked = ad.enabled !== false;
  $('btnOpenAdmin').disabled = !ad.enabled || !ad.port;
  $('adminState').innerHTML = !ad.enabled
    ? '<div class="muted">Off on this station (turn it on in Setup › Network).</div>'
    : ad.error
      ? `<div class="warnbox">${esc(ad.error)}</div>`
      : (ad.urls || []).map((u) => `<div><span class="mono">${esc(u.url)}</span> <span class="muted">${u.tailscale ? 'Tailscale (from anywhere on your tailnet)' : esc(u.name)}</span></div>`).join('')
        || `<div class="mono">http://127.0.0.1:${ad.port}/</div>`;
  const tab = n.tablet;
  $('tOn').checked = tab.on;
  $('tDetails').classList.toggle('hidden', !tab.on);
  $('tCode').textContent = tab.code;
  $('tLinks').innerHTML = tab.error ? `<div class="warnbox">${esc(tab.error)}</div>`
    : tab.links.map((l) => `<div class="tablet-link"><img src="${esc(l.qr)}" alt="QR code for ${esc(l.url)}"><div class="mono">${esc(l.url.replace('http://', ''))}</div><div class="muted small">${l.tailscale ? 'Tailscale (from anywhere on your tailnet)' : esc(l.name)}</div></div>`).join('')
      || '<p class="warnbox">This station is not on a network. Join the event wifi first.</p>';
  $('dSecret').placeholder = n.dashboardSecretSet ? '(set, hidden)' : '';
}

function renderRate() {
  const r = S.state.stats.rate;
  const max = Math.max(1, ...r.buckets);
  const me = S.state.station;
  $('rateBig').innerHTML = `
    <div class="ratebox"><div class="n">${r.perHourFrom10}</div><div class="l">per hour, from the last 10 min</div></div>
    <div class="ratebox"><div class="n">${r.last10}</div><div class="l">QSOs, last 10 min</div></div>
    <div class="ratebox"><div class="n">${r.last60}</div><div class="l">QSOs, last 60 min</div></div>`;
  $('rateBars').innerHTML = r.buckets.map((n, i) => {
    const minsAgo = (r.buckets.length - i) * r.bucketMinutes;
    return `<div class="bar" title="${n} QSOs, ${minsAgo - r.bucketMinutes}-${minsAgo} min ago"><div class="fill" style="height:${Math.round((n / max) * 100)}%"></div><span>${n || ''}</span></div>`;
  }).join('');
  const table = (rows, mine) => {
    const list = Object.entries(rows).sort((a, b) => b[1].last60 - a[1].last60 || b[1].qsos - a[1].qsos);
    return list.length ? `<table class="matrix"><thead><tr><th></th><th>10 min</th><th>60 min</th><th>Per hour</th><th>Total</th></tr></thead><tbody>${list.map(([k, v]) =>
      `<tr class="${k === mine ? 'mine' : ''}"><td>${esc(k)}</td><td>${v.last10}</td><td>${v.last60}</td><td>${v.last10 * 6}</td><td>${v.qsos}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No QSOs yet.</p>';
  };
  $('rateStations').innerHTML = table(r.byStation, me.name);
  $('rateOperators').innerHTML = table(r.byOperator, me.operator);
}

// ---- operators -----------------------------------------------------------
function clock(ms) { return ms ? new Date(ms).toISOString().slice(11, 16) + 'z' : ''; }
function since(ms) {
  if (!ms) return '';
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function renderOperators() {
  const st = S.state.stats;
  const os = st.operatorStats;
  const air = st.onAir || { stations: [], doubled: [] };
  const me = S.state.station;
  $('opsDoubled').innerHTML = air.doubled.map((d) => `<div class="warnbox">${esc(d.call)} is signed in on ${d.stations.map(esc).join(' and ')}. Sign out where they aren't operating, or their QSOs go under the wrong station.</div>`).join('');
  $('opsOnAir').innerHTML = `<table class="peers"><thead><tr><th>Station</th><th>Operator</th><th>Band / mode</th><th>On since</th><th>Their QSOs here, 60 min</th><th>Last QSO</th></tr></thead><tbody>${air.stations.map((r) => `
    <tr class="${r.self ? 'mine' : ''} ${r.online ? '' : 'muted'}"><td><span class="dot ${r.online ? 'on' : 'off'}"></span>${esc(r.name || '(unnamed)')}${r.self ? ' <span class="muted">(this one)</span>' : ''}${r.role && r.role !== 'main' ? ` <span class="muted">${esc(r.role.toUpperCase())}</span>` : ''}${r.online ? '' : ` <span class="muted">offline, heard ${esc(ago(r.lastSeen))}</span>`}</td>
    <td>${r.operator ? `<b class="mono">${esc(r.operator)}</b> ${esc(r.operatorName)}` : '<span class="muted">nobody signed in</span>'}</td>
    <td class="mono">${esc(r.band)} ${esc(r.mode)}</td>
    <td title="First QSO of this operator's current run at this station">${r.run ? `${esc(clock(r.runSince))} <span class="muted">(${esc(since(r.runSince))}, ${r.run} QSO${r.run === 1 ? '' : 's'})</span>` : '<span class="muted">no QSOs yet</span>'}</td>
    <td>${r.last60}</td>
    <td>${r.lastQsoAt ? `${esc(clock(r.lastQsoAt))} <span class="muted">${esc(since(r.lastQsoAt))} ago</span>` : ''}</td></tr>`).join('')}</tbody></table>`;

  if (!os.operators.length) { $('opsTable').innerHTML = '<p class="muted">No QSOs yet.</p>'; $('opsDetail').innerHTML = ''; return; }
  const onNow = {};
  for (const r of air.stations) if (r.online && r.operator) (onNow[r.operator] = onNow[r.operator] || []).push(r.name || '(unnamed)');
  const bands = os.bandsUsed;
  $('opsTable').innerHTML = `<div class="hscroll"><table class="matrix ops"><thead><tr><th>Operator</th><th>QSOs</th><th class="contest-only">Points</th><th>CW</th><th>Phone</th><th>Digital</th>${bands.map((b) => `<th>${esc(b)}</th>`).join('')}<th>60 min</th><th>Best hour</th><th>Last QSO</th><th class="left">On now</th></tr></thead><tbody>${os.operators.map((o) => `
    <tr data-op="${esc(o.call)}" class="${o.call === me.operator ? 'mine' : ''} ${o.call === S.opPick ? 'picked' : ''}">
      <td>${o.call ? `${esc(o.call)} <span class="muted">${esc(o.name)}</span>` : '<span class="muted">(no operator)</span>'}</td>
      <td title="${Math.round(o.share * 100)}% of all QSOs">${o.qsos}</td><td class="contest-only">${o.points}</td>
      ${['CW', 'PH', 'DG'].map((g) => `<td class="${o.modes[g] ? '' : 'zero'}">${o.modes[g] || 0}</td>`).join('')}
      ${bands.map((b) => `<td class="${o.bands[b] ? '' : 'zero'}">${o.bands[b] || 0}</td>`).join('')}
      <td>${o.last60}</td>
      <td title="${o.bestHour.from ? `From ${esc(clock(o.bestHour.from))}` : ''}">${o.bestHour.count}</td>
      <td>${o.lastAt ? `${esc(clock(o.lastAt))} <span class="muted">${esc(o.lastStation)}</span>` : ''}</td>
      <td class="left">${esc((onNow[o.call] || []).join(', '))}</td></tr>`).join('')}</tbody></table></div>`;

  const o = os.operators.find((x) => x.call === S.opPick);
  if (!o) { $('opsDetail').innerHTML = ''; return; }
  const groups = [['PH', 'Phone'], ['CW', 'CW'], ['DG', 'Digital']];
  const rows = Object.keys(o.bands).length ? bands.filter((b) => o.bands[b]) : [];
  $('opsDetail').innerHTML = `<h3>${esc(o.call || '(no operator)')} ${esc(o.name)}</h3>
    <p class="muted">First QSO ${esc(clock(o.firstAt))}, last ${esc(clock(o.lastAt))}. Stations: ${Object.entries(o.stations).map(([n, c]) => `${esc(n)} ${c}`).join(', ') || 'none'}.</p>
    ${rows.length ? `<table class="matrix"><thead><tr><th>Band</th>${groups.map(([, l]) => `<th>${l}</th>`).join('')}<th>Total</th></tr></thead><tbody>${rows.map((b) => `<tr><td>${esc(b)}</td>${groups.map(([g]) => `<td class="${o.cells[`${b} ${g}`] ? '' : 'zero'}">${o.cells[`${b} ${g}`] || 0}</td>`).join('')}<td>${o.bands[b]}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No QSOs yet.</p>'}`;
}

// ---- radio, messages, Stream Deck --------------------------------------
function rigGroup() { return modeGroup(S.state.station.mode); }
// Phone messages spoken by the computer instead of the radio's voice memories.
function ttsOn() { return S.state.voice && S.state.voice.source === 'tts'; }
// Can F1-F8 send right now?
function macrosReady() {
  const r = S.state.rig; const g = rigGroup();
  if (g === 'DG') return false;
  if (g === 'PH' && ttsOn() && S.state.voice.ptt === 'vox') return true;
  return r.connected;
}

function renderRig() {
  const r = S.state.rig;
  const el = $('rigStatus');
  const w = S.state.wsjtx;
  if (!r.enabled && w && w.enabled) {
    el.textContent = w.heard ? `WSJT-X ${w.dialKhz ? w.dialKhz.toFixed(1) + ' kHz ' : ''}${w.mode || ''}` : (w.listening ? 'WSJT-X: waiting' : `WSJT-X: ${w.error || 'off'}`);
    el.className = 'rig-status ' + (w.heard ? 'on' : w.listening ? 'off' : 'bad');
  } else if (!r.enabled) { el.textContent = 'No radio'; el.className = 'rig-status off'; }
  else if (r.connected) {
    el.textContent = `${r.model} ${r.freqKhz ? r.freqKhz.toFixed(1) + ' kHz' : ''} ${r.mode || ''}${r.sending ? ' · SENDING' : ''}`;
    el.className = 'rig-status ' + (r.sending ? 'sending' : 'on');
  } else { el.textContent = r.error ? `Radio: ${r.error}` : 'Radio not connected'; el.className = 'rig-status bad'; }
  el.title = r.enabled ? r.make === 'kenwood' ? `${r.model} on ${r.port}` : `${r.port} at ${r.baud} baud, address ${r.address}h` : 'Set up a radio in Setup';
  const g = rigGroup();
  const ms = S.state.macros;
  $('macroBar').innerHTML = ms.map((m, i) => {
    const what = g === 'CW' ? m.cw : g === 'PH' ? (ttsOn() ? fillText(m.say) : (m.voice || `T${i + 1}`)) : '';
    return `<button data-macro="${i + 1}" title="${esc(what)}" ${!macrosReady() ? 'disabled' : ''}><kbd>F${i + 1}</kbd> ${esc(m.label)}</button>`;
  }).join('');
  const cw = g === 'CW';
  $('wpmBox').classList.toggle('hidden', !cw);
  $('cwFree').classList.toggle('hidden', !cw || !r.connected);
  $('btnRigStop').classList.add('hidden'); // the sending bar has its own Stop
  $('wpmVal').textContent = r.wpm;
  $('rigBar').classList.toggle('hidden', !r.enabled);
  cwReader.update();
  renderKeyer();
}

function fillText(text) {
  const ev = S.state.event; const st = S.state.station;
  const ctx = { MYCALL: st.role === 'gota' && ev.gotaCall ? ev.gotaCall : ev.call, MYCLASS: ev.class, MYSECT: ev.section, MYPARK: (ev.parks || []).join(' '), CALL: F.call.value.trim(), OP: st.operator };
  return String(text || '').replace(/\{(MYCALL|MYCLASS|MYSECT|MYPARK|CALL|OP)\}/gi, (_, k) => String(ctx[k.toUpperCase()] || '').toUpperCase()).replace(/\s+/g, ' ').trim();
}

// The Keyer tab: every message with what it will actually send, always visible.
function renderKeyer() {
  const r = S.state.rig;
  const g = rigGroup();
  $('kNoRadio').classList.toggle('hidden', r.enabled);
  const st = $('kStatus');
  if (!r.enabled) { st.textContent = 'No radio'; st.className = 'k-status off'; }
  else if (!r.connected) { st.textContent = r.error ? `Radio: ${r.error}` : 'Radio not connected'; st.className = 'k-status bad'; }
  else { st.textContent = `${r.model} ${r.freqKhz ? r.freqKhz.toFixed(1) + ' kHz' : ''} ${r.mode || ''}${r.sending ? '  ·  SENDING' : '  ·  ready'}`; st.className = 'k-status ' + (r.sending ? 'sending' : 'on'); }
  $('kHow').textContent = g === 'CW' ? 'CW: each key sends its text through the radio\'s keyer.'
    : g === 'PH' && ttsOn() ? `Phone: each key speaks its message with the computer's voice${S.state.voice.ptt === 'civ' ? ' and keys the radio' : ' (the radio\'s VOX keys it)'}. Calls are spelled phonetically.`
    : g === 'PH' ? `Phone: each key plays the radio's voice memory with the same number (T1 to T${r.voiceCount}).`
    : 'Digital: messages are off. Switch the mode to CW or phone.';
  const off = !macrosReady();
  $('kButtons').innerHTML = S.state.macros.map((m, i) => {
    const note = String(m.voice || '').replace(/^T\d\s*/, '');
    const what = g === 'PH' && ttsOn() ? `“${fillText(m.say) || '(empty)'}”` : g === 'PH' ? `Voice memory T${i + 1}${note ? ' · ' + note : ''}` : fillText(m.cw) || '(empty)';
    return `<button class="k-btn" data-macro="${i + 1}" ${off ? 'disabled' : ''}><span class="k-key">F${i + 1}</span><span class="k-label">${esc(m.label)}</span><span class="k-text">${esc(what)}</span></button>`;
  }).join('');
  $('kStop').disabled = !r.connected && !(S.state.voice && S.state.voice.playing);
  $('kSayBox').classList.toggle('hidden', !(g === 'PH' && ttsOn()));
  $('kWpmBox').classList.toggle('hidden', g !== 'CW');
  $('kFreeBox').classList.toggle('hidden', g !== 'CW');
  $('kWpmVal').textContent = r.wpm;
  if (document.activeElement !== $('kEsm')) $('kEsm').checked = S.state.station.esm !== false;
  renderSendBar();
}

function renderWsjtxSetup() {
  const w = S.state.wsjtx;
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v ?? ''; };
  $('wEnabled').checked = w.enabled; $('wFollow').checked = w.follow;
  set('wPort', w.port); set('wGroup', w.group);
  let text;
  let kind = 'muted';
  if (!w.enabled) text = 'Off.';
  else if (!w.listening) { text = w.error || 'Not listening yet'; kind = 'status bad'; }
  else if (w.heard) {
    text = `Hearing ${w.app || 'WSJT-X'}${w.version ? ' ' + w.version : ''} on UDP ${w.port}` + (w.dialKhz ? `: ${w.dialKhz.toFixed(1)} kHz ${w.mode || ''}` : '') + (w.specialOp ? ` · activity: ${w.specialOp}` : '');
    kind = 'status good';
  } else text = `Listening on UDP ${w.port}${w.group ? ` (group ${w.group})` : ''}. Nothing heard from WSJT-X yet.`;
  $('wState').textContent = text;
  $('wState').className = kind;
  const warns = [];
  if (w.enabled && w.eventBansWsjt) warns.push(`${w.contestName} does not allow FT8, FT4 or other WSJT modes. Contacts WSJT-X sends are still logged, but score nothing and are left out of the Cabrillo file.`);
  if (w.enabled && w.heard && w.fieldDayMode === false && !w.eventBansWsjt) warns.push(`WSJT-X is not in ARRL Field Day mode (activity: ${w.specialOp || 'none'}), so contacts arrive without class and section and can't be logged. Settings › Advanced › Special operating activity › ARRL Field Day.`);
  $('wWarn').textContent = warns.join(' ');
  $('wWarn').classList.toggle('hidden', !warns.length);
  $('wLog').innerHTML = w.log.map((e) => `<div class="status ${esc(e.kind || '')}" style="font-size:14px">${utc(new Date(e.at).toISOString())} ${esc(e.text)}</div>`).join('');
}

async function renderRigSetup() {
  renderWsjtxSetup();
  const r = S.state.rig;
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v ?? ''; };
  $('rEnabled').checked = r.enabled; $('rFollow').checked = r.follow;
  const kenwood = r.make === 'kenwood';
  set('rMake', r.make);
  $('rHelpIcom').classList.toggle('hidden', kenwood); $('rHelpKenwood').classList.toggle('hidden', !kenwood);
  $('vHelpIcom').classList.toggle('hidden', kenwood); $('vHelpKenwood').classList.toggle('hidden', !kenwood);
  $('rAddressBox').classList.toggle('hidden', kenwood);
  $('rBaudAuto').hidden = !kenwood; $('rBaudAuto').disabled = !kenwood;
  set('rBaud', String(r.baud)); set('rAddress', r.address); set('rWpm', r.wpm); set('rBreakIn', r.breakIn || 'semi');
  if (!S.ports) { S.ports = []; refreshPorts(); }
  const ports = S.ports.some((p) => p.path === r.port) || !r.port ? S.ports : [...S.ports, { path: r.port, label: `${r.port} (not found now)` }];
  if (document.activeElement !== $('rPort')) {
    $('rPort').innerHTML = '<option value="">Choose a port…</option>' + ports.map((p) => `<option value="${esc(p.path)}">${esc(p.label)}</option>`).join('');
    $('rPort').value = r.port || '';
  }
  $('rigSetupState').textContent = !r.enabled ? 'Radio off.' : r.connected ? `Connected to the ${r.model}: ${r.freqKhz ? r.freqKhz.toFixed(1) + ' kHz ' : ''}${r.mode || ''}` : (r.error || 'Not connected yet');
  if (!$('macroEdit').contains(document.activeElement)) {
    $('macroEdit').innerHTML = S.state.macros.map((m, i) => `<tr>
      <td><kbd>F${i + 1}</kbd></td>
      <td><input data-m="${i}" data-k="label" value="${esc(m.label)}" maxlength="12"></td>
      <td><input data-m="${i}" data-k="cw" value="${esc(m.cw)}" maxlength="120" spellcheck="false"></td>
      <td><input data-m="${i}" data-k="voice" value="${esc(m.voice)}" maxlength="30"></td>
      <td><input data-m="${i}" data-k="say" value="${esc(m.say || '')}" maxlength="160"></td></tr>`).join('');
  }
  renderVoiceSetup();
  const c = S.state.control;
  if (!c.port) $('deckLinks').innerHTML = '<p class="status bad">The Stream Deck link is not running.</p>';
  else if (!c.token) $('deckLinks').innerHTML = '<p class="muted">Unlock setup to see the addresses (they carry this station\'s key).</p>';
  else {
    const base = `http://127.0.0.1:${c.port}/api`;
    const rows = [
      ...S.state.macros.map((m, i) => [`F${i + 1} ${m.label}`, `${base}/macro/${i + 1}?key=${c.token}`]),
      ['Stop sending', `${base}/stop?key=${c.token}`],
      ['Voice memory 1 (always, any mode)', `${base}/voice/1?key=${c.token}`],
      ['Say any text (synthesized voice)', `${base}/say?text=QRZ%20Field%20Day%20%7BMYCALL%7D&key=${c.token}`],
      ['Any CW text', `${base}/cw?text=CQ%20FD%20%7BMYCALL%7D&key=${c.token}`],
    ];
    $('deckLinks').innerHTML = '<table class="deck"><tbody>' + rows.map(([l, u]) => `<tr><td>${esc(l)}</td><td class="mono sel">${esc(u)}</td></tr>`).join('') + '</tbody></table>';
  }
}

// ---- synthesized voice: setup and the audio player ---------------------------
const RATES = [[-4, 'Slower'], [-2, 'A little slower'], [0, 'Normal'], [2, 'A little faster'], [4, 'Faster'], [6, 'Fast']];

async function loadSoundDevices() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    S.sinks = all.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'communications').map((d) => ({ id: d.deviceId, label: d.label || (d.deviceId === 'default' ? 'Default' : 'Sound device') }));
  } catch { S.sinks = []; }
  if (S.state) renderVoiceSetup();
}

async function loadVoices() {
  try { S.voices = await call(api.voiceVoices()); } catch (err) { S.voices = []; S.voiceError = err.message; }
  if (S.state) renderVoiceSetup();
}

function renderVoiceSetup() {
  const v = S.state.voice;
  if (!v) return;
  const keep = (id) => document.activeElement === $(id);
  if (!keep('vSource')) $('vSource').value = v.source;
  $('vTtsBox').classList.toggle('hidden', v.source !== 'tts');
  if (v.source !== 'tts') return;
  if (!S.voices) { S.voices = []; loadVoices(); }
  if (!S.sinks) { S.sinks = []; loadSoundDevices(); }
  const neural = v.neural || [];
  if (!keep('vVoice')) {
    const natural = neural.filter((n) => n.installed);
    const known = [...S.voices, ...natural.map((n) => n.key)];
    const missing = v.voice && !known.includes(v.voice) ? `<option value="${esc(v.voice)}">${esc(v.voice.replace('neural:', ''))} (not on this station)</option>` : '';
    $('vVoice').innerHTML = missing
      + (natural.length ? '<optgroup label="Natural voices">' + natural.map((n) => `<option value="${esc(n.key)}">${esc(n.name)} · ${esc(n.desc)}</option>`).join('') + '</optgroup>' : '')
      + '<optgroup label="This computer\'s voices"><option value="">Computer default</option>' + S.voices.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('') + '</optgroup>';
    $('vVoice').value = v.voice || '';
  }
  $('vNeural').classList.toggle('hidden', !v.neuralAvailable);
  $('vNeuralList').innerHTML = neural.map((n) => {
    const dl = n.download;
    const using = v.voice === n.key;
    let act;
    if (n.installed) act = (using ? '<b class="status good">In use</b>' : `<button data-nv-use="${esc(n.key)}">Use</button>`) + ` <button data-nv-del="${esc(n.id)}" title="Delete this voice from this station">Delete</button>`;
    else if (dl && !dl.error) act = `<span class="muted">Downloading ${Math.min(99, Math.round((100 * dl.received) / (dl.total || 1)))}%…</span>`;
    else act = `<button data-nv-get="${esc(n.id)}">Download (${n.sizeMb} MB)</button>${dl && dl.error ? ` <span class="status bad">${esc(dl.error)}</span>` : ''}`;
    return `<tr><td><b>${esc(n.name)}</b></td><td class="muted">${esc(n.desc)}</td><td>${act}</td></tr>`;
  }).join('');
  if (!keep('vRate')) {
    const rates = RATES.some(([r]) => r === v.rate) ? RATES : [...RATES, [v.rate, `Speed ${v.rate}`]];
    $('vRate').innerHTML = rates.map(([r, l]) => `<option value="${r}">${l}</option>`).join('');
    $('vRate').value = String(v.rate);
  }
  if (!keep('vVolume')) $('vVolume').value = v.volume;
  if (!keep('vOutput')) {
    const sinks = S.sinks.some((d) => d.id === v.outputId) || !v.outputId ? S.sinks : [...S.sinks, { id: v.outputId, label: `${v.outputLabel || 'Saved device'} (not found now)` }];
    $('vOutput').innerHTML = '<option value="">This computer\'s default speakers</option>' + sinks.filter((d) => d.id !== 'default').map((d) => `<option value="${esc(d.id)}">${esc(d.label)}</option>`).join('');
    $('vOutput').value = v.outputId || '';
  }
  if (!keep('vPtt')) $('vPtt').value = v.ptt;
  if (!keep('vLead')) $('vLead').value = v.leadMs;
  $('vPhonetic').checked = v.phonetic !== false;
  $('vSectNames').checked = v.sectionNames !== false;
  const warn = !v.available ? 'This computer has no text to speech.'
    : S.voiceError ? `Text to speech: ${S.voiceError}`
    : !v.outputId ? 'Pick the radio\'s sound device, or the audio goes to this computer\'s speakers.'
    : v.ptt === 'civ' && !S.state.rig.connected ? 'Connect the radio above so the logger can key it.' : '';
  if (!S.voiceStateMsg || !S.voiceStateUntil || S.voiceStateUntil < Date.now()) { $('vState').textContent = warn; $('vState').className = warn ? 'status warn' : 'muted'; }
}

// Find the saved sound device: by id, or by name if the id changed.
function findSink(id, label) {
  const sinks = S.sinks || [];
  if (sinks.some((d) => d.id === id)) return id;
  const byName = label && sinks.find((d) => d.label === label);
  return byName ? byName.id : null;
}

S.player = null;
async function playVoice(msg) {
  if (S.player) { S.player.el.pause(); S.player = null; }
  const finish = (info) => { if (S.player && S.player.id === msg.id) { URL.revokeObjectURL(S.player.url); S.player = null; } call(api.voiceDone(msg.id, info)).catch(() => {}); };
  try {
    const url = URL.createObjectURL(new Blob([msg.audio], { type: 'audio/wav' }));
    const el = new Audio(url);
    el.volume = msg.volume ?? 1;
    S.player = { id: msg.id, el, url };
    if (msg.sinkId) {
      if (!S.sinks || !S.sinks.length) await loadSoundDevices();
      const sink = findSink(msg.sinkId, msg.sinkLabel);
      if (!sink) throw new Error(`Sound device "${msg.sinkLabel || 'for the radio'}" isn't connected`);
      if (sink !== msg.sinkId) call(api.setVoice({ outputId: sink })).catch(() => {});
      await el.setSinkId(sink);
    }
    el.addEventListener('ended', () => finish({ ok: true }));
    el.addEventListener('error', () => finish({ ok: false, error: 'The sound could not be played' }));
    await el.play();
  } catch (err) {
    setStatus(`Voice: ${err.message || err}`, 'bad');
    finish({ ok: false, error: err.message || String(err) });
  }
}

function stopVoicePlayer(msg) {
  if (S.player && (!msg || S.player.id === msg.id)) { S.player.el.pause(); URL.revokeObjectURL(S.player.url); S.player = null; }
}

async function refreshPorts() {
  try { S.ports = await call(api.rigPorts()); } catch { S.ports = []; }
  if (S.state) renderRigSetup();
}

// ---- sending bar ----------------------------------------------------------
// Times come from the main process clock; offset corrects for any drift.
function renderSendBar() {
  const r = S.state && S.state.rig;
  const q = r ? (r.sendQueue || []) : [];
  const now = Date.now() + (S.clockOffset || 0);
  const live = q.filter((e) => e.end > now);
  const bar = $('sendBar');
  if (!live.length) { bar.classList.add('hidden'); clearInterval(S.sendTimer); S.sendTimer = null; return; }
  bar.classList.remove('hidden');
  const parts = live.map((e) => {
    if (e.kind === 'voice') return `<span class="cur">VOICE T${e.n}${e.label ? ' · ' + esc(e.label) : ''}</span>`;
    if (e.kind === 'say') return `<span class="cur">VOICE${e.label ? ' · ' + esc(e.label) : ''}</span> <span class="todo">“${esc(e.text)}”</span>`;
    if (now < e.start) return `<span class="next">${esc(e.text)}</span>`;
    const ends = e.charEnds || [];
    let i = ends.findIndex((t) => t > now);
    if (i < 0) i = e.text.length;
    return `<span class="done">${esc(e.text.slice(0, i))}</span><span class="cur">${esc(e.text.slice(i, i + 1))}</span><span class="todo">${esc(e.text.slice(i + 1))}</span>`;
  });
  bar.innerHTML = `<span class="tx">TX</span><span class="msgs">${parts.join('<span class="sep">›</span>')}</span><button class="stop" id="sendStop" title="Stop sending (Esc)">Stop <kbd>Esc</kbd></button>`;
  if (!S.sendTimer) S.sendTimer = setInterval(renderSendBar, 60);
}

function onRigUpdate(r) {
  if (!S.state) return;
  const before = S.state.rig;
  S.state.rig = r;
  if (r.now) S.clockOffset = r.now - Date.now();
  renderRig();
  renderSendBar();
  if (r.freqKhz !== before.freqKhz) fillFreqFromRig();
}

// With "follow the radio" on, the kHz field shows the radio's frequency.
function fillFreqFromRig() {
  const r = S.state.rig;
  if (!r.connected || !r.freqKhz || !r.follow || S.editing || document.activeElement === F.freq) return;
  F.freq.value = r.freqKhz.toFixed(1).replace(/\.0$/, '');
}

async function runMacro(n, callText) {
  try {
    const text = (callText ?? F.call.value).trim().toUpperCase();
    const res = await call(api.rigMacro(n, text));
    setStatus(res.kind === 'cw' ? `Sending: ${res.sent}` : res.kind === 'say' ? `Said: ${res.sent}` : `Playing voice memory ${res.sent}`, 'good');
    if ((res.kind === 'cw' || res.kind === 'say') && text.includes('?') && String(res.sent).includes(text)) clearPartialMark();
    return true;
  } catch (err) { setStatus(err.message, 'bad'); return false; }
}

// Once a partial like "K4?" has gone out, take the ? back off so the box
// holds just the letters copied so far, ready for the rest of the call.
function clearPartialMark() {
  if (!F.call.value.includes('?')) return;
  F.call.value = F.call.value.replace(/\?/g, '').trim();
  F.call.focus();
  F.call.setSelectionRange(F.call.value.length, F.call.value.length);
  F.call.dispatchEvent(new Event('input', { bubbles: true }));
}

// The ? button beside the call box: send what is typed so far plus a ?.
async function sendPartial() {
  const part = F.call.value.replace(/\?/g, '').trim().toUpperCase();
  F.call.focus();
  if (!part) { setStatus('Type the part of the call you have first', 'warn'); return false; }
  const r = S.state.rig;
  if (!r.enabled || !r.connected) { setStatus('Radio not connected', 'bad'); return false; }
  if (rigGroup() !== 'CW') { setStatus('The ? button sends CW; switch the mode to CW', 'warn'); return false; }
  try {
    const res = await call(api.rigCw(`${part}?`));
    setStatus(`Sending: ${res?.sent || part + '?'}`, 'good');
    clearPartialMark();
    return true;
  } catch (err) { setStatus(err.message, 'bad'); return false; }
}

// "Enter sends messages", N1MM style, for running in CW:
//   empty call box          -> F1 (CQ)
//   call with a ?  (K4?)    -> F5 (the call as typed), stay in the call box
//   call, exchange missing  -> F6 (their call + our exchange), go to the exchange
//   exchange complete       -> log it, then F3 (TU)
function esmOn() {
  const r = S.state.rig;
  const g = rigGroup();
  return S.state.station.esm !== false && !S.editing && macrosReady() && (g === 'CW' || (g === 'PH' && ttsOn()));
}

async function enterPressed() {
  if (!esmOn()) return submit();
  const callText = F.call.value.trim().toUpperCase();
  const active = document.activeElement;
  if (!callText) return runMacro(1);
  if (callText.includes('?')) return runMacro(5, callText);
  // General logging: only the call is needed. Enter in the call box sends their
  // call and report; Enter in any other box logs it.
  if (S.static.general) {
    if (active === F.call) { await runMacro(6, callText); G.name.focus(); G.name.select(); return; }
  }
  const next = S.static.general ? null : !F.cls.value.trim() ? F.cls : !F.section.value.trim() ? F.section : null;
  if (next) {
    if (active === F.call || active === F.band || active === F.mode || active === F.freq) await runMacro(6, callText);
    next.focus(); next.select();
    return;
  }
  if (await submit()) {
    const logged = $('status').textContent;
    const kind = $('status').className.replace('status', '').trim();
    if (await runMacro(3, callText)) setStatus(`${logged} · TU sent`, kind || 'good');
  }
}

async function stopSending() {
  try { await call(api.rigStop()); setStatus('Stopped sending', 'warn'); } catch (err) { setStatus(err.message, 'bad'); }
}

async function bumpWpm(d) {
  try { const w = await call(api.rigWpm(d)); $('wpmVal').textContent = w; $('kWpmVal').textContent = w; S.state.rig.wpm = w; } catch (err) { setStatus(err.message, 'bad'); }
}

// Changelog text (markdown bullets) as a short list.
function notesHtml(text) {
  const items = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  return '<ul>' + items.map((l) => `<li>${esc(l.replace(/^[-*]\s+/, '')).replace(/`([^`]+)`/g, '<code>$1</code>')}</li>`).join('') + '</ul>';
}

function renderUpdate() {
  const u = S.state.update;
  const a = u && u.available;
  const d = u && u.download;
  const bar = $('updateBar');
  let html = '';
  if (u.auto && d && d.status === 'downloaded') {
    html = `<span class="msg"><b>N4JHC Logger ${esc(d.version)} is downloaded.</b> ${u.held ? 'It waits until the event is over. To install it anyway:' : u.installOnQuit ? 'It installs when you close the logger, or now:' : 'Install it between contests; the log is kept.'}</span><button id="uInstall" class="primary">Restart and install</button>${u.dismissed === d.version ? '' : '<button id="uLater">Later</button>'}`;
    if (u.dismissed === d.version) html = '';
  } else if (u.auto && d && d.status === 'downloading') {
    html = u.dismissed === d.version ? '' : `<span class="msg">Downloading N4JHC Logger ${esc(d.version)} in the background… ${d.percent || 0}%</span><button id="uLater">Hide</button>`;
  } else if (a && u.dismissed !== a.version) {
    html = `<span class="msg"><b>N4JHC Logger ${esc(a.version)} is out</b> (this station has ${esc(u.current)}). Install it between contests: the log is kept.</span><button id="uDownload" class="primary">Download</button><button id="uLater">Later</button>`;
  }
  const notesVersion = (d && d.version) || (a && a.version);
  if (html && a && a.notes && notesVersion === a.version) {
    html = html.replace('<span class="msg">', '<span class="msg">').replace(/(<button id="uLater")/, '<button id="uNotes">What\'s new</button>$1');
    if (!/uLater/.test(html)) html += '<button id="uNotes">What\'s new</button>';
    if (S.showNotes) html += `<div class="notes">${notesHtml(a.notes)}</div>`;
  }
  bar.classList.toggle('hidden', !html);
  if (html && bar.innerHTML !== html) bar.innerHTML = html;
  if (document.activeElement !== $('uChecks')) $('uChecks').checked = u.checks;
  $('uAutoRow').classList.toggle('hidden', !u.auto);
  if (document.activeElement !== $('uOnQuit')) $('uOnQuit').checked = u.installOnQuit;
  const dl = u.auto && d ? (d.status === 'downloaded' ? ` ${d.version} is downloaded and ready to install.` : d.status === 'downloading' ? ` Downloading ${d.version} (${d.percent || 0}%).` : d.status === 'error' ? ` Download of ${d.version} failed: ${d.error}` : '') : '';
  $('uState').textContent = `This station runs ${u.current}. ` + (dl || (a ? `${a.version} is available.` : u.lastChecked ? `Up to date as of ${new Date(u.lastChecked).toLocaleTimeString()}.` : u.checks ? 'Not checked yet (needs internet).' : 'Checks are off.'));
}

// ---- battery warning ----------------------------------------------------------
// No sound: with the radio as the computer's sound device it could go on the air.
let batteryApi = null;

function renderPower(p) {
  const bar = $('powerBar');
  const badge = $('powerBadge');
  badge.classList.toggle('hidden', !p);
  if (p) {
    badge.textContent = p.pct == null ? 'On battery' : `Battery ${p.pct}%`;
    badge.className = `netbadge ${p.stage === 'battery' ? 'warn' : 'bad'}`;
  }
  const show = Boolean(p && p.show);
  if (show) {
    bar.className = `powerbar ${p.stage}`;
    if ($('powerTitle').textContent !== p.title) $('powerTitle').textContent = p.title;
    if ($('powerText').textContent !== p.text) $('powerText').textContent = p.text;
  }
  bar.classList.toggle('hidden', !show);
}

async function checkPower() {
  const b = batteryApi;
  renderPower(await call(api.getPower(b ? { pct: Math.round(b.level * 100), minutes: b.dischargingTime / 60 } : {})));
}

async function watchPower() {
  const check = () => checkPower().catch(() => {});
  api.onPower(check);
  $('powerOk').addEventListener('mousedown', (e) => e.preventDefault()); // the cursor stays in the entry line
  $('powerOk').addEventListener('click', async () => renderPower(await call(api.dismissPower())));
  check();
  setInterval(check, 15000); // in case the computer doesn't report a change
  try { batteryApi = await navigator.getBattery(); } catch { return; /* no charge shown, the warning still works */ }
  for (const ev of ['levelchange', 'chargingchange', 'dischargingtimechange']) batteryApi.addEventListener(ev, check);
  check();
}

// ---- print page (Setup) ------------------------------------------------------------
const PRINT_KEEP = ['pSheet', 'pClosing', 'pNudgeX', 'pNudgeY']; // depend on the labels and printer, so remembered

function printOptions() {
  return {
    calls: $('pCalls').value, from: $('pFrom').value, to: $('pTo').value,
    sheet: $('pSheet').value, closing: $('pClosing').value, start: $('pStart').value,
    nudgeX: $('pNudgeX').value, nudgeY: $('pNudgeY').value, outlines: $('pOutlines').checked,
  };
}

async function renderPrint() {
  if (!$('page-print').offsetParent) return; // not on screen
  const seq = S.printSeq = (S.printSeq || 0) + 1;
  const n = await call(api.countPrint(printOptions()));
  if (seq !== S.printSeq) return; // a newer count is on its way
  const many = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;
  $('pLog').textContent = `from ${S.state.event.name || S.static.contestName}`;
  $('pCount').textContent = n.contacts ? `${many(n.contacts, 'contact')} with ${many(n.stations, 'station')}` : 'No contacts match.';
  $('pLabels').textContent = n.labels ? `${many(n.labels, 'label')} on ${many(n.sheets, 'sheet')}` : '';
  $('pStart').max = n.perSheet;
  $('pMissing').textContent = `Not in this log${$('pFrom').value || $('pTo').value ? ' on those dates' : ''}: ${n.notFound.join(', ')}`;
  $('pMissing').classList.toggle('hidden', !n.notFound.length);
  document.querySelectorAll('[data-print]').forEach((b) => { b.disabled = !n.contacts; });
}

function wirePrint() {
  const update = () => renderPrint().catch((err) => setStatus(err.message, 'bad'));
  for (const id of PRINT_KEEP) {
    const kept = localStorage.getItem(`print.${id}`);
    if (kept !== null) $(id).value = kept;
    if ($(id).tagName === 'SELECT' && !$(id).value) $(id).selectedIndex = 0;
  }
  $('page-print').addEventListener('input', (e) => {
    if (PRINT_KEEP.includes(e.target.id)) localStorage.setItem(`print.${e.target.id}`, e.target.value);
    update();
  });
  $('page-print').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-print]');
    if (!b) return;
    b.disabled = true;
    try {
      const file = await call(api.savePrint(b.dataset.print, printOptions()));
      if (file) setStatus(`Saved ${file} and opened it.${b.dataset.print === 'labels' ? ' Print it at Actual size (100%).' : ''}`, 'good');
    } catch (err) { setStatus(err.message, 'bad'); }
    update();
  });
}

function renderAll(flash) {
  renderHeader();
  renderParked();
  renderLog();
  renderSections(flash);
  renderStates();
  renderMatrix();
  renderScore();
  renderSetup();
  renderMap();
  renderBandPlan();
  renderNetwork();
  renderRate();
  renderOperators();
  renderUpdate();
  renderRig();
  fillFreqFromRig();
  if (!$('tab-setup').classList.contains('hidden')) renderRigSetup();
}

async function runFind() {
  S.logFind = $('logFind').value.trim();
  S.found = S.logFind ? await call(api.searchQsos(S.logFind)) : [];
}

async function refresh(flash) {
  S.state = await call(api.getState());
  if (S.state.eventId !== S.static.eventId || (S.state.event.type === 'pota') !== S.static.pota) {
    // Another station (or this one) switched contest: reload its rules and lists.
    S.static = await call(api.getStatic());
    buildStaticUi();
    S.logFind = ''; $('logFind').value = '';
  }
  if (S.logFind) await runFind();
  applyTheme(S.state.station.theme);
  if (!S.editing) {
    if (document.activeElement !== F.band) F.band.value = S.state.station.band;
    if (document.activeElement !== F.mode) F.mode.value = S.state.station.mode;
    if (S.rstMode !== F.mode.value) fillRst();
  }
  renderAll(flash);
  await loadCheck();
}

// ---- entry --------------------------------------------------------------
function clearEntry() {
  F.call.value = '';
  for (const el of [F.call, F.cls, F.section, F.time, ...Object.values(G)]) el.classList.remove('field-error', 'dupe');
  $('partials').innerHTML = ''; $('sectionHints').innerHTML = '';
  if (S.editing) {
    S.editing = null;
    $('entry').classList.remove('editing');
    $('btnLog').textContent = 'Log';
    $('btnCancelEdit').classList.add('hidden');
    F.band.value = S.state.station.band;
    F.mode.value = S.state.station.mode;
    F.freq.value = S.freqBefore; // not the edited contact's, or the next one logs with it
  }
  clearExchange();
  F.call.focus();
}

async function checkCall() {
  const text = F.call.value.trim();
  if (!text) { F.call.classList.remove('dupe'); $('partials').innerHTML = ''; if (S.statusFromCheck) setStatus(''); return; }
  const res = await call(api.checkCall(text, F.band.value, modeGroup(F.mode.value)));
  if (F.call.value.trim().toUpperCase() !== res.call) return; // typed on since
  const dupe = res.dupe && !(S.editing && S.editing.call === res.call);
  F.call.classList.toggle('dupe', dupe);
  const others = res.worked.filter((w) => !(w.band === F.band.value && w.mode_group === modeGroup(F.mode.value)));
  const here = res.today.filter((w) => w.band === F.band.value && w.mode === F.mode.value);
  if (here.length && !S.editing) {
    const from = [...new Set(here.flatMap((w) => w.their_parks.split(',')).filter(Boolean))];
    setStatus(`${res.call} already worked today on ${F.band.value} ${F.mode.value}${from.length ? ` from ${from.join(', ')}` : ''}. Counts again on another band or mode, from another park, or after 0000 UTC.`, 'warn', true);
  } else if (res.last && !S.editing) {
    const l = res.last;
    setStatus(`${res.call} worked before: ${[l.name, l.qth, l.state].filter(Boolean).join(', ')}${l.name || l.qth || l.state ? ' · ' : ''}${l.band} ${l.mode}, ${l.ts.slice(5, 10)} ${utc(l.ts)}`, 'good', true);
  } else if (dupe) setStatus(`DUPE: ${res.call} already worked on ${F.band.value} ${modeGroup(F.mode.value)}`, 'bad', true);
  else if (others.length) setStatus(`${res.call} worked on ${others.map((w) => `${w.band} ${w.mode_group}`).join(', ')}: new here`, 'good', true);
  else if (S.statusFromCheck) setStatus('');
  $('partials').innerHTML = res.partials.filter((c) => c !== res.call)
    .map((c) => `<span class="hint" data-call="${esc(c)}">${esc(c)}</span>`).join('');
}

function scheduleCheck() {
  clearTimeout(S.checkTimer);
  S.checkTimer = setTimeout(() => checkCall().catch(() => {}), 120);
}

function renderSectionHints() {
  const hints = sectionHints(F.section.value);
  $('sectionHints').innerHTML = F.section.value.trim()
    ? hints.map((s) => `<span class="hint" data-sec="${s.code}" title="${esc(s.name)}">${s.code}</span>`).join('') || '<span class="muted">no match</span>'
    : '';
}

async function parkCurrent() {
  const text = F.call.value.replace(/\//g, '').trim();
  if (!text) { F.call.value = ''; return; }
  const slot = await call(api.park(text));
  setStatus(`Parked ${text.toUpperCase()} in slot ${slot}`, 'warn');
  F.call.value = ''; clearExchange();
  F.call.classList.remove('dupe');
  $('partials').innerHTML = ''; $('sectionHints').innerHTML = '';
  await refresh();
  F.call.focus();
}

async function recallParked(slot) {
  if (!S.state.parked.some((p) => p.slot === slot)) return;
  // Whatever is in the call field now gets parked, so nothing is lost.
  const current = F.call.value.replace(/\//g, '').trim();
  const recalled = await call(api.unpark(slot));
  if (current) await call(api.park(current));
  F.call.value = recalled || '';
  clearExchange();
  setStatus(`Recalled ${recalled}` + (current ? `; parked ${current.toUpperCase()}` : ''), 'warn');
  await refresh();
  F.call.focus();
  F.call.setSelectionRange(F.call.value.length, F.call.value.length);
  scheduleCheck();
}

// One at a time: a second Enter while the first is being logged would log it twice.
async function submit() {
  if (S.submitting) return false;
  S.submitting = true;
  try { return await submitEntry(); } finally { S.submitting = false; }
}

async function submitEntry() {
  for (const el of [F.call, F.cls, F.section, F.time, ...Object.values(G)]) el.classList.remove('field-error');
  let section = F.section.value.trim();
  const hints = sectionHints(section);
  const exact = hints.find((h) => h.code === section.toUpperCase() || h.name.toUpperCase() === section.toUpperCase());
  if (!exact && hints.length === 1) section = hints[0].code;
  const input = {
    call: F.call.value, class: F.cls.value, section,
    band: F.band.value, mode: F.mode.value, freq_khz: F.freq.value.trim() || null,
  };
  if (S.static.general) for (const [k, el] of Object.entries(G)) input[k] = el.value;
  const before = new Set(S.state.stats.sectionsWorked);
  try {
    let q;
    if (S.editing) {
      q = await call(api.updateQso(S.editing.id, { ...input, time_utc: F.time.value, operator: F.op.value }));
      setStatus(`Updated ${q.call}`, 'good');
    } else {
      q = await call(api.logQso(input));
    }
    const wasEdit = Boolean(S.editing);
    clearEntry();
    await refresh();
    const fresh = new Set(S.state.stats.sectionsWorked.filter((s) => !before.has(s)));
    if (fresh.size) renderSections(fresh);
    if (!wasEdit) {
      const repeat = S.static.pota && S.state.stats.pota.repeats.includes(q.id);
      const theirPark = S.static.pota && q.their_parks ? ` · PARK TO PARK ${q.their_parks.replace(/,/g, ' ')}` : '';
      const dupe = S.state.recent.find((r) => r.id === q.id)?.dupe;
      const banned = (S.static.bannedModes || []).includes(q.mode);
      setStatus(`Logged ${[q.call, q.class, q.section, q.name, q.state].filter(Boolean).join(' ')} on ${q.band} ${q.mode_group}` + (dupe ? ' (dupe, 0 points)' : '') + (banned ? ` (${q.mode} is not allowed in ${S.static.contestName}: 0 points)` : '') + (fresh.size ? ` · NEW SECTION ${[...fresh].join(' ')}` : '') + theirPark + (repeat ? ' (repeat today, POTA won\'t count it)' : ''), dupe || banned || repeat ? 'warn' : 'good');
    }
    return true;
  } catch (err) {
    const el = { call: F.call, class: F.cls, section: F.section, time: F.time, ...G }[err.field];
    if (el) { el.classList.add('field-error'); el.focus(); el.select(); }
    setStatus(err.message, 'bad');
    return false;
  }
}

function startEdit(q) {
  if (!S.editing) S.freqBefore = F.freq.value;
  S.editing = q;
  F.call.value = q.call; F.cls.value = q.class; F.section.value = q.section;
  for (const [k, el] of Object.entries(G)) el.value = q[k] || '';
  F.band.value = q.band; F.mode.value = q.mode; F.freq.value = q.freq_khz ?? '';
  F.time.value = q.ts.slice(0, 16).replace('T', ' '); F.op.value = q.operator || '';
  $('entry').classList.add('editing');
  $('btnLog').textContent = 'Save';
  $('btnCancelEdit').classList.remove('hidden');
  setStatus(`Editing ${q.call} from ${utc(q.ts)}. Enter saves, Esc cancels.`, 'warn');
  F.call.focus();
}

async function deleteQso(q) {
  if (!q || !window.confirm(`Delete ${q.call} on ${q.band} ${q.mode}?`)) return;
  await call(api.deleteQso(q.id));
  if (S.editing && S.editing.id === q.id) clearEntry();
  await refresh();
  setStatus(`Deleted ${q.call}`, 'warn');
}

// From the call to the first box that needs typing. The usual report is already in.
function focusExchange() {
  const el = S.static.general ? G.name : F.cls;
  el.focus(); el.select();
}

// The CW reader: what it needs from the rest of the window.
const cwReader = new CwReader({
  $, esc, setStatus,
  getState: () => S.state,
  sections: () => (S.static.general ? [] : allSections().map((s) => s.code)),
  check: (callText) => call(api.checkCall(callText, S.state.station.band, 'CW')),
  save: (patch) => call(api.setCwRead(patch)),
  allow: () => call(api.allowAudioIn()),
  scan: { start: () => call(api.scanStart()), stop: () => call(api.scanStop()), goto: (khz) => call(api.scanGoto(khz)), nudge: (hz) => call(api.scanNudge(hz)) },
  // Clicked: into the entry line, never further. Logging and sending stay with the operator.
  fillCall: (callText) => {
    if (S.editing) { setStatus('Finish the edit first (Enter saves, Esc cancels)', 'warn'); return; }
    if (F.call.value.trim().toUpperCase() !== callText) clearExchange();
    F.call.value = callText;
    F.call.focus();
    F.call.dispatchEvent(new Event('input', { bubbles: true }));
  },
  fillExchange: (x) => {
    if (S.editing) { setStatus('Finish the edit first (Enter saves, Esc cancels)', 'warn'); return; }
    F.cls.value = x.class; F.section.value = x.section;
    renderSectionHints();
    F.section.focus();
  },
});

// ---- wiring -------------------------------------------------------------
function wire() {
  F.call.addEventListener('input', () => {
    if (F.call.value.includes('//')) { parkCurrent(); return; }
    scheduleCheck();
  });
  F.section.addEventListener('input', renderSectionHints);
  let freqTimer;
  F.freq.addEventListener('input', () => { clearTimeout(freqTimer); freqTimer = setTimeout(() => checkFreq().catch(() => {}), 250); });
  F.band.addEventListener('change', async () => {
    // A frequency left over from another band goes, or it would pull the band back.
    clearTimeout(freqTimer);
    const khz = F.freq.value.trim();
    if (khz) {
      const res = await call(api.checkFreq(Number(khz), F.band.value, modeGroup(F.mode.value)));
      if (res.band !== F.band.value && F.freq.value.trim() === khz) F.freq.value = '';
    }
    if (!S.editing) await call(api.setStation({ band: F.band.value }));
    S.bpBand = null;
    scheduleCheck(); await refresh(); checkFreq();
  });
  F.mode.addEventListener('change', async () => {
    if (!S.editing) await call(api.setStation({ mode: F.mode.value }));
    scheduleCheck(); await refresh(); checkFreq();
  });
  $('btnLog').addEventListener('click', submit);
  $('btnCancelEdit').addEventListener('click', () => { clearEntry(); setStatus(''); });

  // Space moves between exchange fields, as in most contest loggers.
  $('btnPartial').addEventListener('mousedown', (e) => e.preventDefault());
  $('btnPartial').addEventListener('click', () => sendPartial());
  F.call.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); focusExchange(); } });
  F.cls.addEventListener('keydown', (e) => { if (e.key === ' ') { e.preventDefault(); F.section.focus(); F.section.select(); } });

  document.addEventListener('keydown', (e) => {
    const inEntry = $('entry').contains(document.activeElement);
    if (e.key === 'F12') { e.preventDefault(); parkCurrent(); return; }
    if (/^F[1-8]$/.test(e.key) && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); runMacro(Number(e.key.slice(1))); return; }
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      if (S.state.rig.enabled && rigGroup() === 'CW') { e.preventDefault(); bumpWpm(e.key === 'PageUp' ? 2 : -2); }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') { e.preventDefault(); toggleOpMenu(); return; }
    if (!$('opMenu').classList.contains('hidden')) {
      if (e.key === 'Escape') { e.preventDefault(); toggleOpMenu(false); F.call.focus(); return; }
      if (/^[1-9]$/.test(e.key) && !['INPUT', 'SELECT'].includes(document.activeElement.tagName)) {
        const op = S.state.operators[Number(e.key) - 1];
        if (op) { e.preventDefault(); pickOperator(op.call); }
        return;
      }
      if (e.key === 'Enter' && document.activeElement.closest('.op-add')) { e.preventDefault(); $('btnOpAdd').click(); }
      return;
    }
    if (e.altKey && /^Digit[1-9]$/.test(e.code)) { e.preventDefault(); recallParked(Number(e.code.slice(5))); return; }
    if (e.key === 'Escape') {
      e.preventDefault();
      // First Esc stops the radio sending; Esc again clears the entry.
      if (S.state.rig.sending) { stopSending(); return; }
      clearEntry(); setStatus(''); return;
    }
    if (e.key === 'Enter' && inEntry && document.activeElement.tagName !== 'BUTTON' && document.activeElement !== $('cwFree')) { e.preventDefault(); enterPressed(); }
  });

  $('partials').addEventListener('click', (e) => {
    const c = e.target.closest('[data-call]');
    if (c) { F.call.value = c.dataset.call; scheduleCheck(); focusExchange(); }
  });
  $('sectionHints').addEventListener('click', (e) => {
    const s = e.target.closest('[data-sec]');
    if (s) { F.section.value = s.dataset.sec; renderSectionHints(); F.section.focus(); }
  });
  $('parkedList').addEventListener('click', (e) => {
    const c = e.target.closest('[data-slot]');
    if (c) recallParked(Number(c.dataset.slot));
  });

  $('logBody').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del]');
    if (del) {
      e.stopPropagation();
      await deleteQso(S.logRows.find((r) => r.id === del.dataset.del));
      return;
    }
    const row = e.target.closest('tr[data-id]');
    if (row) startEdit(S.logRows.find((r) => r.id === row.dataset.id));
  });

  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${b.dataset.tab}`));
    if (b.dataset.tab === 'setup') { renderRigSetup(); showSetupPage(S.setupPage); }
    if (b.dataset.tab === 'ready') loadReady();
    loadCheck().catch((err) => setStatus(err.message, 'bad'));
    if (b.dataset.tab === 'map') initMap().catch((err) => setStatus(`Map failed: ${err.message}`, 'bad'));
  });
  $('neededOnly').addEventListener('change', () => renderSections());

  const guarded = (fn) => async (...a) => { try { await fn(...a); } catch (err) { setStatus(err.message, 'bad'); await refresh(); } };
  const ev = (id, key, upper = true) => $(id).addEventListener('change', guarded(async () => {
    const v = upper ? $(id).value.trim().toUpperCase() : $(id).value.trim();
    await call(api.setEvent({ [key]: v })); await refresh();
  }));
  $('sEventType').addEventListener('change', guarded(async () => {
    const c = S.state.eventChoices.find((x) => x.id === $('sEventType').value);
    const { label } = c;
    $('sEventType').blur();
    if (!window.confirm(`Switch every station to ${label}? Each event keeps its own log; switching back brings the other log back.`)) { await refresh(); return; }
    await call(api.setEvent(c.contest === 'GENERAL' ? { contest: c.contest, special: c.special } : { contest: c.contest, year: c.year })); await refresh();
    setStatus(`Now logging ${label}`, 'good');
  }));
  $('btnNewEvent').addEventListener('click', guarded(async () => {
    const name = $('newEventName').value.trim();
    const callsign = $('newEventCall').value.trim().toUpperCase();
    if (!window.confirm(`Start "${name}" as ${callsign} and switch every station to it?`)) return;
    await call(api.createEvent({ name, call: callsign }));
    $('newEventName').value = ''; $('newEventCall').value = '';
    await refresh();
    setStatus(`Now logging ${name}`, 'good');
  }));
  $('btnNewPota').addEventListener('click', guarded(async () => {
    const parks = $('newPotaParks').value.trim().toUpperCase();
    const callsign = $('newPotaCall').value.trim().toUpperCase();
    if (!window.confirm(`Start a Parks on the Air log for ${parks || '(no park)'} as ${callsign || '(no callsign)'} and switch every station to it?`)) return;
    await call(api.createPota({ parks, call: callsign, state: $('newPotaState').value }));
    for (const id of ['newPotaParks', 'newPotaCall', 'newPotaState']) $(id).value = '';
    await refresh();
    setStatus(`Now logging ${S.state.event.name}`, 'good');
  }));
  $('btnPota').addEventListener('click', guarded(async () => {
    const r = await call(api.exportPota());
    if (!r) return;
    const notes = [
      r.noOperator && `${r.noOperator} contact${r.noOperator === 1 ? ' has' : 's have'} no operator, which POTA needs in a club log`,
      r.short.length && `under 10 contacts on ${r.short.join(', ')}, so no activation credit for ${r.short.length === 1 ? 'that day' : 'those days'}`,
    ].filter(Boolean);
    setStatus(`Saved ${r.files.length === 1 ? r.files[0] : `${r.files.length} files, one per park`}${notes.length ? `. Note: ${notes.join('; ')}.` : ''}`, notes.length ? 'warn' : 'good');
  }));
  ev('sEventName', 'name', false); ev('sParks', 'parks');
  ev('sCall', 'call'); ev('sGota', 'gotaCall'); ev('sClass', 'class'); ev('sSection', 'section');
  ev('sPower', 'power', false); ev('sClub', 'club', false);
  const st = (id, key, upper = true) => $(id).addEventListener('change', guarded(async () => {
    const v = upper ? $(id).value.trim().toUpperCase() : $(id).value.trim();
    await call(api.setStation({ [key]: v })); await refresh();
  }));
  st('sStationName', 'name', false); st('sRole', 'role', false);

  $('btnOperator').addEventListener('click', () => toggleOpMenu());
  window.addEventListener('resize', () => { if (!$('opMenu').classList.contains('hidden')) toggleOpMenu(true); });
  $('opList').addEventListener('click', (e) => { const b = e.target.closest('[data-op]'); if (b) pickOperator(b.dataset.op); });
  $('btnOpAdd').addEventListener('click', guarded(async () => {
    const callsign = $('opNewCall').value.trim().toUpperCase();
    await call(api.addOperator({ call: callsign, name: $('opNewName').value, license: $('opNewLicense').value }));
    $('opNewCall').value = ''; $('opNewName').value = '';
    await pickOperator(callsign);
  }));
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('.op-wrap')) toggleOpMenu(false); });
  $('opAdmin').addEventListener('click', guarded(async (e) => {
    const b = e.target.closest('[data-rmop]');
    if (b && window.confirm(`Remove operator ${b.dataset.rmop}?`)) { await call(api.removeOperator(b.dataset.rmop)); await refresh(); }
  }));

  const unlock = guarded(async () => {
    try {
      await call(api.unlock($('unlockPw').value));
      $('unlockPw').value = ''; $('unlockMsg').textContent = '';
    } catch (err) { $('unlockMsg').textContent = err.message; }
    await refresh();
  });
  $('btnUnlock').addEventListener('click', unlock);
  $('setupNav').addEventListener('click', (e) => {
    const b = e.target.closest('[data-spage]');
    if (!b) return;
    showSetupPage(b.dataset.spage);
    if (!$('setupLock').classList.contains('hidden')) $('unlockPw').focus();
  });
  $('lockBar').addEventListener('click', guarded(async (e) => {
    const go = e.target.closest('[data-spage-go]');
    if (go) { showSetupPage(go.dataset.spageGo); $('newPw').focus(); return; }
    if (e.target.closest('#btnLockBar')) { await call(api.lock()); await refresh(); }
  }));
  const scoreUnlock = guarded(async () => {
    try {
      await call(api.unlock($('scoreUnlockPw').value));
      $('scoreUnlockPw').value = ''; $('scoreUnlockMsg').textContent = '';
    } catch (err) { $('scoreUnlockMsg').textContent = err.message; }
    await refresh();
  });
  $('btnScoreUnlock').addEventListener('click', scoreUnlock);
  $('scoreUnlockPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); scoreUnlock(); } });
  $('unlockPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); unlock(); } });
  $('btnSetPw').addEventListener('click', guarded(async () => {
    await call(api.setPassword($('newPw').value)); $('newPw').value = '';
    setStatus('Settings password saved', 'good'); await refresh();
  }));
  $('btnClearPw').addEventListener('click', guarded(async () => {
    if (window.confirm('Remove the settings password?')) { await call(api.setPassword('')); await refresh(); }
  }));
  $('btnLockNow').addEventListener('click', guarded(async () => { await call(api.lock()); await refresh(); }));
  $('nKey').addEventListener('change', guarded(async () => { await call(api.setNetwork({ eventKey: $('nKey').value })); await refresh(); }));
  $('nPeers').addEventListener('change', guarded(async () => { await call(api.setNetwork({ manualPeers: $('nPeers').value })); await refresh(); }));
  $('dUrl').addEventListener('change', guarded(async () => { await call(api.setDashboard({ url: $('dUrl').value })); await refresh(); }));
  $('dSecret').addEventListener('change', guarded(async () => { await call(api.setDashboard({ secret: $('dSecret').value })); $('dSecret').value = ''; await refresh(); }));
  $('nAdmin').addEventListener('change', guarded(async () => { await call(api.setNetwork({ adminEnabled: $('nAdmin').checked })); await refresh(); }));
  $('tOn').addEventListener('change', guarded(async () => { await call(api.setTablet({ on: $('tOn').checked })); await refresh(); }));
  $('btnTabletCode').addEventListener('click', guarded(async () => {
    if (window.confirm('Make a new tablet code? Tablets in use have to enter it before they can log again.')) { await call(api.setTablet({ newCode: true })); await refresh(); }
  }));
  $('btnOpenAdmin').addEventListener('click', guarded(async () => { await call(api.openAdmin()); }));
  $('btnUploadNow').addEventListener('click', guarded(async () => { await call(api.uploadNow()); await refresh(); }));
  cwReader.wire();
  api.onRig(onRigUpdate);
  api.onVoicePlay((msg) => playVoice(msg));
  api.onVoiceStop((msg) => stopVoicePlayer(msg));
  if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', () => loadSoundDevices());
  let findTimer;
  $('logFind').addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(async () => { await runFind(); renderLog(); }, 150); });
  $('logFind').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); $('logFind').value = ''; runFind().then(renderLog); F.call.focus(); } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); } });
  $('btnBigNeeded').addEventListener('click', () => api.openNeeded());
  for (const b of document.querySelectorAll('[data-visitor]')) b.addEventListener('click', () => api.openVisitor());
  $('updateBar').addEventListener('click', async (e) => {
    if (e.target.closest('#uNotes')) { S.showNotes = !S.showNotes; renderUpdate(); return; }
    if (e.target.closest('#uDownload')) await call(api.openUpdate());
    else if (e.target.closest('#uInstall')) { if (window.confirm('Close the logger, install the update and start it again? The log is kept.')) await call(api.installUpdate()); }
    else if (e.target.closest('#uLater')) { const u = S.state.update; await call(api.dismissUpdate((u.download && u.download.version) || u.available.version)); await refresh(); }
    F.call.focus();
  });
  $('uOnQuit').addEventListener('change', async () => { await call(api.setInstallOnQuit($('uOnQuit').checked)); await refresh(); });
  $('uChecks').addEventListener('change', async () => { await call(api.setUpdateChecks($('uChecks').checked)); await refresh(); });
  $('uCheckNow').addEventListener('click', async () => {
    $('uState').textContent = 'Checking…';
    const u = await call(api.checkUpdate());
    await refresh();
    if (u.unreachable) $('uState').textContent = `This station runs ${u.current}. Could not reach GitHub (no internet?).`;
  });
  $('btnSummary').addEventListener('click', async () => {
    try {
      const r = await call(api.exportSummary());
      if (r) setStatus(r.warnings.length ? `Summary saved to ${r.file}. Check: ${r.warnings.join(' ')}` : `Summary saved to ${r.file} and opened for printing`, r.warnings.length ? 'warn' : 'good');
    } catch (err) { setStatus(err.message, 'bad'); }
  });
  $('btnRecap').addEventListener('click', async () => {
    try {
      const r = await call(api.exportRecap());
      if (r) setStatus(`Recap saved to ${r.dir}.${r.warnings.length ? ` Check: ${r.warnings.join(' ')}` : ''}`, r.warnings.length ? 'warn' : 'good');
    } catch (err) { setStatus(err.message, 'bad'); }
  });
  F.call.addEventListener('input', () => { api.setEntryCall(F.call.value.trim()); if (!$('tab-keyer').classList.contains('hidden')) renderKeyer(); });
  $('opsTable').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-op]');
    if (!tr) return;
    S.opPick = S.opPick === tr.dataset.op ? null : tr.dataset.op;
    renderOperators();
  });
  const showTab = (name) => document.querySelector(`#tabs [data-tab="${name}"]`).click();
  $('btnRecheck').addEventListener('click', async () => {
    $('btnRecheck').disabled = true;
    $('readyAt').textContent = 'Checking…';
    await loadReady(api.recheckReady);
    $('btnRecheck').disabled = false;
  });
  $('tab-ready').addEventListener('click', (e) => {
    const go = e.target.closest('[data-ready-go]');
    if (go) { showTab('setup'); showSetupPage(go.dataset.readyGo); }
    const rm = e.target.closest('[data-ready-rm]');
    if (rm) loadReady(() => api.removeReady(rm.dataset.readyRm));
  });
  document.addEventListener('click', (e) => { if (e.target.closest('[data-check-open]')) showTab('check'); });
  $('tab-check').addEventListener('click', guarded(async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const { checkOk, checkUndo, checkEdit, checkDel, field } = b.dataset;
    if (checkOk || checkUndo) { await loadCheck(() => api.acceptLogCheck(checkOk || checkUndo, Boolean(checkOk))); return; }
    const q = S.check.open.flatMap((f) => f.qsos).find((x) => x.id === (checkEdit || checkDel));
    if (checkDel) await deleteQso(q);
    else {
      startEdit(q);
      const el = F[field === 'class' ? 'cls' : field];
      el.focus(); el.select();
    }
  }));
  $('kButtons').addEventListener('click', (e) => { const b = e.target.closest('[data-macro]'); if (b) { runMacro(Number(b.dataset.macro)); F.call.focus(); } });
  $('kStop').addEventListener('click', () => { stopSending(); F.call.focus(); });
  $('kEsm').addEventListener('change', async () => { await call(api.setStation({ esm: $('kEsm').checked })); await refresh(); F.call.focus(); });
  $('kWpmUp').addEventListener('click', () => bumpWpm(2));
  $('kWpmDown').addEventListener('click', () => bumpWpm(-2));
  $('kGoSetup').addEventListener('click', () => { showTab('setup'); showSetupPage('radio'); });
  $('kEdit').addEventListener('click', () => { showTab('setup'); showSetupPage('messages'); });
  $('macroBar').addEventListener('click', (e) => { const b = e.target.closest('[data-macro]'); if (b) { runMacro(Number(b.dataset.macro)); F.call.focus(); } });
  $('btnRigStop').addEventListener('click', () => { stopSending(); F.call.focus(); });
  $('sendBar').addEventListener('click', (e) => { if (e.target.closest('#sendStop')) { stopSending(); F.call.focus(); } });
  $('wpmUp').addEventListener('click', () => bumpWpm(2));
  $('wpmDown').addEventListener('click', () => bumpWpm(-2));
  const freeCw = (el) => el.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      const text = el.value.trim();
      if (!text) return;
      try { await call(api.rigCw(text)); setStatus(`Sending: ${text.toUpperCase()}`, 'good'); el.value = ''; } catch (err) { setStatus(err.message, 'bad'); }
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (S.state.rig.sending) stopSending(); else { el.value = ''; F.call.focus(); } }
  });
  freeCw($('cwFree')); freeCw($('kFree'));
  const rigSet = (patch) => guarded(async () => { await call(api.setRig(patch())); await refresh(); renderRigSetup(); })();
  $('rEnabled').addEventListener('change', () => rigSet(() => ({ enabled: $('rEnabled').checked })));
  $('rFollow').addEventListener('change', () => rigSet(() => ({ follow: $('rFollow').checked })));
  $('rPort').addEventListener('change', () => rigSet(() => ({ port: $('rPort').value, enabled: true })));
  $('rMake').addEventListener('change', () => rigSet(() => ({ make: $('rMake').value })));
  $('rBaud').addEventListener('change', () => rigSet(() => ({ baud: Number($('rBaud').value) || 'auto' })));
  $('rAddress').addEventListener('change', () => rigSet(() => ({ address: $('rAddress').value.trim().replace(/h$/i, '').toUpperCase() || '94' })));
  $('rWpm').addEventListener('change', () => rigSet(() => ({ wpm: Math.max(6, Math.min(48, Number($('rWpm').value) || 22)) })));
  $('rBreakIn').addEventListener('change', () => rigSet(() => ({ breakIn: $('rBreakIn').value })));
  $('btnRigPorts').addEventListener('click', () => refreshPorts());
  const voiceSet = (patch) => guarded(async () => { await call(api.setVoice(patch())); await refresh(); renderRigSetup(); renderRig(); })();
  $('vSource').addEventListener('change', () => voiceSet(() => ({ source: $('vSource').value })));
  $('vVoice').addEventListener('change', () => voiceSet(() => ({ voice: $('vVoice').value })));
  $('vRate').addEventListener('change', () => voiceSet(() => ({ rate: Number($('vRate').value) })));
  $('vVolume').addEventListener('change', () => voiceSet(() => ({ volume: Number($('vVolume').value) })));
  $('vOutput').addEventListener('change', () => voiceSet(() => ({ outputId: $('vOutput').value, outputLabel: $('vOutput').value ? $('vOutput').selectedOptions[0].textContent : '' })));
  $('vPtt').addEventListener('change', () => voiceSet(() => ({ ptt: $('vPtt').value })));
  $('vLead').addEventListener('change', () => voiceSet(() => ({ leadMs: Number($('vLead').value) || 0 })));
  $('vPhonetic').addEventListener('change', () => voiceSet(() => ({ phonetic: $('vPhonetic').checked })));
  $('vSectNames').addEventListener('change', () => voiceSet(() => ({ sectionNames: $('vSectNames').checked })));
  $('vNeuralList').addEventListener('click', guarded(async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.nvGet) { b.disabled = true; await call(api.neuralDownload(b.dataset.nvGet)); await refresh(); renderVoiceSetup(); }
    else if (b.dataset.nvUse) { await call(api.setVoice({ voice: b.dataset.nvUse })); await refresh(); renderVoiceSetup(); renderRig(); }
    else if (b.dataset.nvDel) {
      if (!window.confirm('Delete this voice from this station? You would need the internet to download it again.')) return;
      await call(api.neuralRemove(b.dataset.nvDel)); await refresh(); renderVoiceSetup();
    }
  }));
  $('vRefreshDev').addEventListener('click', () => { loadSoundDevices(); loadVoices(); });
  const preview = (n) => async () => {
    $('vState').textContent = 'Playing…'; $('vState').className = 'muted';
    try { const said = await call(api.voicePreview(n)); $('vState').textContent = `Said: ${said}`; $('vState').className = 'status good'; }
    catch (err) { $('vState').textContent = err.message; $('vState').className = 'status bad'; }
    S.voiceStateMsg = true; S.voiceStateUntil = Date.now() + 8000;
  };
  $('vPreview').addEventListener('click', preview(1));
  $('vPreview6').addEventListener('click', preview(6));
  $('kSay').addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      const text = $('kSay').value.trim();
      if (!text) return;
      try { const said = await call(api.voiceSay(text)); setStatus(`Said: ${said}`, 'good'); $('kSay').value = ''; } catch (err) { setStatus(err.message, 'bad'); }
    } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (S.state.rig.sending) stopSending(); else { $('kSay').value = ''; F.call.focus(); } }
  });
  const wsjtxSet = (patch) => guarded(async () => { await call(api.setWsjtx(patch())); await refresh(); renderWsjtxSetup(); })();
  $('wEnabled').addEventListener('change', () => wsjtxSet(() => ({ enabled: $('wEnabled').checked })));
  $('wFollow').addEventListener('change', () => wsjtxSet(() => ({ follow: $('wFollow').checked })));
  $('wPort').addEventListener('change', () => wsjtxSet(() => ({ port: Number($('wPort').value) || 2237 })));
  $('wGroup').addEventListener('change', () => wsjtxSet(() => ({ group: $('wGroup').value })));
  api.onWsjtx((ev) => { setStatus(ev.text, ev.kind); refresh().then(() => { if (!$('tab-setup').classList.contains('hidden')) renderWsjtxSetup(); }).catch(() => {}); });
  $('btnSaveMacros').addEventListener('click', guarded(async () => {
    const list = S.state.macros.map((m) => ({ ...m }));
    $('macroEdit').querySelectorAll('input[data-m]').forEach((el) => { list[Number(el.dataset.m)][el.dataset.k] = el.dataset.k === 'cw' ? el.value.toUpperCase() : el.value; });
    await call(api.setMacros(list)); document.activeElement.blur(); await refresh(); renderRigSetup();
    setStatus('Messages saved for every station', 'good');
  }));
  $('btnResetMacros').addEventListener('click', guarded(async () => {
    if (!window.confirm('Put all eight messages back to the defaults?')) return;
    await call(api.setMacros(S.static.defaultMacros)); await refresh(); renderRigSetup();
  }));
  let changedTimer;
  api.onChanged(() => { clearTimeout(changedTimer); changedTimer = setTimeout(() => refresh().catch(() => {}), 150); });
  $('bpBands').addEventListener('click', (e) => { const b = e.target.closest('[data-bp]'); if (b) { S.bpBand = b.dataset.bp; renderBandPlan(); } });

  $('btnTheme').addEventListener('click', async () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    await call(api.setStation({ theme: next }));
    F.call.focus();
  });

  $('btnBackupDir').addEventListener('click', guarded(async () => { await call(api.chooseBackupDir()); await refresh(); }));
  $('btnBackupNow').addEventListener('click', async () => { await call(api.backupNow()); await refresh(); });
  $('btnAdif').addEventListener('click', async () => {
    const f = await call(api.exportAdif()); if (f) setStatus(`ADIF saved to ${f}`, 'good');
  });
  $('btnCabrillo').addEventListener('click', async () => {
    const f = await call(api.exportCabrillo()); if (f) setStatus(`Cabrillo saved to ${f}`, 'good');
  });
}

function buildStaticUi() {
  F.band.innerHTML = S.static.bands.map((b) => `<option value="${b.id}">${b.id}</option>`).join('');
  $('sPower').innerHTML = S.static.power.map((p) => `<option value="${p.id}">${esc(p.label)}${S.static.scoring === 'objectives' ? '' : ` (×${p.multiplier})`}</option>`).join('');
  $('bonusList').innerHTML = S.static.bonuses.map((b) => `<tr data-row="${b.id}">
    <td><label for="b-${b.id}">${esc(b.label)}</label> <span class="na-tag"></span></td>
    <td>${b.per ? `<input type="number" min="0" id="b-${b.id}" data-bonus="${b.id}">` : `<input type="checkbox" id="b-${b.id}" data-bonus="${b.id}" ${b.derived ? 'disabled' : ''}>`}</td>
    <td class="pts">${b.om ? `×${b.om}` : `${b.points}${b.per ? ' each' : ''}`}</td>
    <td><input class="note" data-note="${b.id}" placeholder="Proof: where it is, who has it" maxlength="500"></td></tr>`).join('');
  const { general } = S.static;
  document.body.classList.toggle('general', general);
  document.body.classList.toggle('pota', S.static.pota);
  for (const [tab, show] of [['sections', !general], ['map', !general], ['check', !general], ['states', general]]) document.querySelector(`#tabs [data-tab="${tab}"]`).classList.toggle('hidden', !show);
  document.querySelector('#tabs [data-tab="score"]').textContent = general ? 'Totals' : 'Score';
  $('sCallLabel').textContent = general ? 'Callsign on the air' : 'Club call';
  $('sSectionLabel').textContent = S.static.pota ? 'State the park is in' : general ? 'Our state (sent in messages)' : 'Section';
  $('sClass').placeholder = S.static.contest === 'WFD' ? '2O' : '4A';
  $('sClassLabel').textContent = S.static.contest === 'WFD' ? 'Class (number + H/I/O/M)' : 'Class';
  $('sGotaWrap').classList.toggle('hidden', S.static.contest !== 'ARRL-FD');
  document.querySelector('#sRole option[value=gota]').hidden = S.static.contest !== 'ARRL-FD';
  F.mode.innerHTML = S.static.modes.map((m) => `<option value="${m.id}">${m.id}${(S.static.bannedModes || []).includes(m.id) ? ' (not allowed)' : ''}</option>`).join('');
  // The open tab may not exist in the event just switched to.
  const open = document.querySelector('#tabs button.active');
  if (open && open.classList.contains('hidden')) {
    const next = document.querySelector('#tabs button:not(.hidden)');
    open.classList.remove('active'); next.classList.add('active');
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${next.dataset.tab}`));
  }
  if (S.staticWired) return;
  S.staticWired = true;
  $('pSheet').innerHTML = S.static.labelSheets.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  $('pClosing').innerHTML = S.static.labelClosings.map((c) => `<option value="${c.id}">${esc(c.text)}</option>`).join('');
  wirePrint();
  $('bonusList').addEventListener('change', async (e) => {
    try {
      const n = e.target.closest('[data-note]');
      if (n) await call(api.setBonusNote(n.dataset.note, n.value));
      const el = !n && e.target.closest('[data-bonus]');
      if (el) await call(api.setBonus(el.dataset.bonus, el.type === 'checkbox' ? el.checked : Number(el.value) || 0));
    } catch (err) { setStatus(err.message, 'bad'); }
    await refresh();
  });
}

async function init() {
  S.static = await call(api.getStatic());
  buildStaticUi();
  wire();
  await refresh();
  setInterval(() => refresh().catch(() => {}), 5000); // peers, upload state, rates, parked ages, lock expiry
  watchPower();
  tickClock();
  setInterval(tickClock, 1000);
  F.call.focus();
}

init().catch((err) => setStatus(`Startup failed: ${err.message}`, 'bad'));
