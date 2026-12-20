// Big needed-sections board: only what is still needed, in type you can read
// across the tent. Updates whenever any station logs.
const api = window.logger;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let divisions = null;
let lastWorked = null;
const justWorked = new Map(); // code -> time it was first worked while this window was open

async function get(p) { const r = await p; if (!r.ok) throw new Error(r.error); return r.value; }

async function refresh() {
  if (!divisions) divisions = (await get(api.getStatic())).divisions;
  const st = await get(api.getState());
  document.documentElement.dataset.theme = st.station.theme === 'dark' ? 'dark' : 'light';
  const worked = new Set(st.stats.sectionsWorked);
  if (lastWorked) for (const c of worked) if (!lastWorked.has(c)) justWorked.set(c, Date.now());
  lastWorked = worked;
  for (const [c, t] of justWorked) if (Date.now() - t > 10 * 60 * 1000) justWorked.delete(c);
  const all = divisions.flatMap((d) => d.sections.map(([code]) => code));
  const need = all.filter((c) => !worked.has(c)).length;
  $('ndTitle').textContent = `${st.event.call || ''} needed sections`;
  $('ndCount').innerHTML = `<b>${need}</b> needed · ${all.length - need} of ${all.length} worked`;
  const showAll = $('ndAll').checked;
  $('ndRecent').innerHTML = justWorked.size
    ? `Just worked: ${[...justWorked.keys()].map((c) => `<span class="nd-new">${esc(c)}</span>`).join(' ')}` : '';
  $('ndGrid').innerHTML = divisions.map((d) => {
    const secs = d.sections.filter(([code]) => showAll || !worked.has(code));
    if (!secs.length) return `<section class="nd-div done"><h2>${esc(d.name)}</h2><div class="nd-all">All worked ✓</div></section>`;
    return `<section class="nd-div"><h2>${esc(d.name)}</h2><div class="nd-secs">${secs.map(([code, name]) =>
      `<span class="nd-sec ${worked.has(code) ? 'worked' : ''}" title="${esc(name)}">${esc(code)}</span>`).join('')}</div></section>`;
  }).join('');
}

$('ndAll').addEventListener('change', refresh);
$('ndFull').addEventListener('click', () => api.setFullScreen());
document.addEventListener('keydown', (e) => {
  if (e.key === 'F11') { e.preventDefault(); api.setFullScreen(); }
  if (e.key === 'Escape') api.setFullScreen(false);
});
let t;
api.onChanged(() => { clearTimeout(t); t = setTimeout(() => refresh().catch(() => {}), 200); });
setInterval(() => refresh().catch(() => {}), 5000);
refresh().catch((err) => { $('ndGrid').textContent = `Error: ${err.message}`; });
