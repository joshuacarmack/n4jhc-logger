// The visitor screen: a full-screen board for a TV or spare laptop. It reads this
// station's own log, so it works with no internet, and only ever shows things.
const api = window.logger;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let shapes = []; // { el, sections }
let seen = null; // contacts already shown, null until the first look at the log
let eventName = null;

async function get(p) { const r = await p; if (!r.ok) throw new Error(r.error); return r.value; }

async function drawMap() {
  const map = await get(api.getVisitorMap());
  const all = [...map.main, ...map.insets.flatMap((i) => i.shapes)];
  const paths = (list) => list.map((s) => `<path d="${s.d}"/>`).join('');
  $('vMap').innerHTML = paths(map.main) + map.insets.map((i) => `<rect x="${i.box[0]}" y="${i.box[1]}" width="${i.box[2]}" height="${i.box[3]}" rx="4"/>${paths(i.shapes)}<text x="${i.box[0] + 6}" y="${i.box[1] + 15}">${esc(i.label)}</text>`).join('');
  shapes = [...$('vMap').querySelectorAll('path')].map((el, i) => ({ el, sections: all[i].sections }));
  for (const s of shapes) s.el.addEventListener('animationend', () => s.el.classList.remove('new'));
}

function ago(at) {
  const min = Math.floor((Date.now() - at) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} hr ago` : new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function render(v) {
  document.documentElement.dataset.theme = v.theme === 'dark' ? 'dark' : 'light';
  if (v.eventName !== eventName) { eventName = v.eventName; seen = null; } // another log: nothing in it is news
  $('vCall').textContent = v.call;
  $('vEvent').textContent = v.eventName;
  $('vCut').classList.toggle('hidden', !v.cutOff);
  $('vTiles').innerHTML = v.tiles.map((t) => `<div><b>${Number(t.value).toLocaleString()}</b><span>${esc(t.label)}</span></div>`).join('');
  const top = Math.max(1, ...v.buckets);
  $('vBars').innerHTML = v.buckets.map((n) => `<i style="height:${(n / top) * 100}%"></i>`).join('');
  $('vCaption').textContent = v.mapCaption;
  $('vAbout').textContent = v.about;
  $('vOnAir').innerHTML = v.onAir.length ? `On the air now: ${v.onAir.map((s) => `<span><b>${esc(s.operator)}</b> ${esc(s.how)}, ${esc(s.band)}</span>`).join('')}` : '';

  const fresh = new Set(seen ? v.latest.filter((q) => !seen.has(q.id)).map((q) => q.id) : []);
  // Keep a row highlighted while its animation runs, even if the list is redrawn.
  const now = Date.now();
  for (const id of fresh) news.set(id, now);
  for (const [id, t] of news) if (now - t > 6000) news.delete(id);
  seen = new Set([...(seen || []), ...v.latest.map((q) => q.id)]);
  const list = $('vLatest');
  list.innerHTML = v.latest.map((q) => `<li${news.has(q.id) ? ` class="new" style="animation-delay:-${now - news.get(q.id)}ms"` : ''}><b>${esc(q.call)}</b><span class="place">${esc(q.place)}</span><span class="how">${esc(q.how)}, ${esc(q.band)} · ${ago(q.at)}</span></li>`).join('')
    || '<li class="none">No contacts yet. They show up here as they are made.</li>';
  while (list.children.length > 1 && list.scrollHeight > list.clientHeight) list.lastChild.remove(); // no half rows

  const worked = new Set(v.worked);
  const flash = new Set(v.latest.filter((q) => fresh.has(q.id)).flatMap((q) => q.sections));
  for (const s of shapes) {
    const n = s.sections.filter((c) => worked.has(c)).length;
    s.el.classList.toggle('all', n === s.sections.length);
    s.el.classList.toggle('part', n > 0 && n < s.sections.length);
    if (s.sections.some((c) => flash.has(c))) s.el.classList.add('new');
  }
}
const news = new Map(); // contact id -> when it first showed

const refresh = () => get(api.getVisitor()).then(render).catch(() => {}); // keep the last picture

function tick() {
  $('vClock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

let idle;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idle);
  idle = setTimeout(() => document.body.classList.add('idle'), 5000);
}
document.addEventListener('mousemove', wake);
document.addEventListener('keydown', (e) => {
  if (e.key === 'F11') { e.preventDefault(); api.setFullScreen(); }
  if (e.key === 'Escape') window.close();
});
window.addEventListener('resize', refresh);

wake();
tick();
setInterval(tick, 1000);
drawMap().catch(() => {}).then(() => {
  refresh();
  let t;
  api.onChanged(() => { clearTimeout(t); t = setTimeout(refresh, 200); });
  setInterval(refresh, 10000); // the rate and "min ago" move on by themselves
});
