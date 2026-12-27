import FRONTEND_HTML from './frontend.html';
import SECTIONS from './sections.json';

const VALID_SECTIONS = new Set(Object.values(SECTIONS).flat());
const MAX_EVENTS_PER_REQUEST = 500;
const D1_BATCH = 100;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;

    if (request.method === 'POST' && pathname === '/ingest') {
      return handleIngest(request, env);
    }
    if (request.method === 'GET' && pathname === '/api/stats') {
      return cachedStats(request, env, ctx, url);
    }
    if (request.method === 'GET' && pathname === '/api/sections') {
      return json(SECTIONS, 200, { 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' });
    }
    if (request.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      return new Response(FRONTEND_HTML, {
        headers: { 'Content-Type': 'text/html;charset=UTF-8' },
      });
    }
    return new Response('Not Found', { status: 404 });
  },
};

// ── Auth ─────────────────────────────────────────────────────────────────────

async function sha256(s) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

async function authorized(request, env) {
  if (!env.INGEST_SECRET) return false;
  const got = request.headers.get('Authorization') || '';
  const [a, b] = await Promise.all([sha256(got), sha256(`Bearer ${env.INGEST_SECRET}`)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// ── Event ────────────────────────────────────────────────────────────────────

async function currentEvent(env) {
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'current_event'").first();
  return (row && row.v) || env.CURRENT_EVENT || 'FD';
}

function cleanEvent(s) {
  const v = String(s || '').trim().toUpperCase();
  return /^[A-Z0-9_-]{1,32}$/.test(v) ? v : '';
}

// ── Ingest ───────────────────────────────────────────────────────────────────

async function handleIngest(request, env) {
  if (!(await authorized(request, env))) {
    return json({ error: 'Unauthorized' }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON' }, 400);
  }

  const events = Array.isArray(body.events) ? body.events : [];
  if (events.length === 0) return json({ ok: true, processed: 0 });
  if (events.length > MAX_EVENTS_PER_REQUEST) {
    return json({ error: `Too many events (max ${MAX_EVENTS_PER_REQUEST})` }, 413);
  }

  // An `event` op in this batch sets the current event for the rest of it.
  let defaultEvent = await currentEvent(env);
  const now = Math.floor(Date.now() / 1000);
  const stmts = [];
  let skipped = 0;

  for (const evt of events) {
    if (!evt || typeof evt !== 'object') { skipped++; continue; }

    if (evt.op === 'upsert' && evt.qso) {
      const q = evt.qso;
      if (!q.id || !q.call || !q.band) { skipped++; continue; }
      const event = cleanEvent(q.event) || defaultEvent;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO qsos (id,event,rev,deleted,call,band,mode,operator,section,ts,ts_epoch,
                             points,is_original,is_dupe,gota,station,class,freq,updated_at)
           VALUES (?,?,?,0,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET
             event=excluded.event, rev=excluded.rev, deleted=0,
             call=excluded.call, band=excluded.band, mode=excluded.mode,
             operator=excluded.operator, section=excluded.section,
             ts=excluded.ts, ts_epoch=excluded.ts_epoch,
             points=excluded.points, is_original=excluded.is_original,
             is_dupe=excluded.is_dupe, gota=excluded.gota, station=excluded.station,
             class=excluded.class, freq=excluded.freq, updated_at=excluded.updated_at
           WHERE excluded.rev > qsos.rev OR (excluded.rev = qsos.rev AND qsos.deleted = 0)`
        ).bind(
          String(q.id).toLowerCase(), event, Number(q.rev) || 0,
          String(q.call).toUpperCase(), String(q.band),
          q.mode || '', (q.operator || '').toUpperCase(), (q.section || '').toUpperCase().trim(),
          q.ts || '', Number(q.ts_epoch) || 0,
          Number(q.points) || 0, q.is_original === undefined ? 1 : (q.is_original ? 1 : 0),
          q.is_dupe ? 1 : 0, q.gota ? 1 : 0,
          q.station ? String(q.station) : null, q.class ? String(q.class).toUpperCase() : null,
          Number(q.freq) || null, now
        )
      );
    } else if (evt.op === 'delete' && evt.id) {
      // Tombstone, so a lagging station re-sending an older upsert can't revive it.
      const event = cleanEvent(evt.event) || defaultEvent;
      stmts.push(
        env.DB.prepare(
          `INSERT INTO qsos (id,event,rev,deleted,call,band,updated_at)
           VALUES (?,?,?,1,'','',?)
           ON CONFLICT(id) DO UPDATE SET deleted=1, rev=excluded.rev, updated_at=excluded.updated_at
           WHERE excluded.rev >= qsos.rev`
        ).bind(String(evt.id).toLowerCase(), event, Number(evt.rev) || 0, now)
      );
    } else if (evt.op === 'event' && evt.event) {
      // Event settings from the logger: id, call, class, section, power_mult, bonus, gota_bonus...
      const e = evt.event;
      const id = cleanEvent(e.id);
      if (!id) { skipped++; continue; }
      defaultEvent = id;
      // The board shows the event picked most recently (`chosen`, ms), so a laptop
      // left on another event can't take it over. Loggers from before `chosen`
      // count as 0: they only set the board until a newer logger has.
      const chosen = Math.max(0, Math.min(Math.floor(Number(e.chosen)) || 0, Date.now()));
      stmts.push(
        env.DB.prepare(
          `INSERT INTO meta (k, v)
           SELECT 'current_event', ?1
           WHERE (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'current_event_chosen') IS NULL
              OR ?2 > (SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'current_event_chosen')
           ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE excluded.v <> meta.v`
        ).bind(id, chosen),
        env.DB.prepare(
          `INSERT INTO meta (k, v) SELECT 'current_event_chosen', CAST(?1 AS TEXT) WHERE ?1 > 0
           ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(excluded.v AS INTEGER) > CAST(meta.v AS INTEGER)`
        ).bind(chosen),
        env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)')
          .bind('event:' + id, JSON.stringify({ ...e, id, updated: new Date().toISOString() }))
      );
    } else if (evt.op === 'station' && evt.station && evt.station.id) {
      // Heartbeat: who is on which station, band and mode.
      const s = evt.station;
      const event = cleanEvent(s.event) || defaultEvent;
      stmts.push(
        env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)')
          .bind(`station:${event}:${String(s.id)}`,
                JSON.stringify({ ...s, event, updated: new Date().toISOString() }))
      );
    } else if (evt.op === 'radiostate' && evt.radio) {
      // Legacy N1MM agent op; kept so last year's agent still works.
      const r = evt.radio;
      stmts.push(
        env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)')
          .bind('radio:' + r.nr, JSON.stringify({ ...r, updated: new Date().toISOString() }))
      );
    } else {
      skipped++;
    }
  }

  for (let i = 0; i < stmts.length; i += D1_BATCH) {
    await env.DB.batch(stmts.slice(i, i + D1_BATCH));
  }

  return json({ ok: true, processed: stmts.length, skipped, event: defaultEvent });
}

// ── Stats ────────────────────────────────────────────────────────────────────

// Everyone looking at the board shares one result for STATS_SECONDS (per
// Cloudflare location), so more viewers don't mean more database reads. On
// *.workers.dev the cache does nothing and every request is worked out afresh.
// A request with the ingest secret skips it (the smoke test).
const STATS_SECONDS = 10;

async function cachedStats(request, env, ctx, url) {
  if (request.headers.has('Authorization') && await authorized(request, env)) return handleStats(env, url);
  const key = new URL('/api/stats', url);
  const event = cleanEvent(url.searchParams.get('event'));
  if (event) key.searchParams.set('event', event);
  const hit = await caches.default.match(key.href);
  if (hit) return forViewer(hit);
  const res = await handleStats(env, url);
  ctx.waitUntil(caches.default.put(key.href, res.clone()));
  return forViewer(res);
}

// Only the shared copy may be kept. Cloudflare rewrites max-age on what comes out of
// its cache (the zone's Browser Cache TTL, 4 hours), which would freeze the board in
// people's browsers, so viewers never get the cached headers.
function forViewer(res) {
  return new Response(res.body, {
    status: res.status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

async function handleStats(env, url) {
  const event = cleanEvent(url.searchParams.get('event')) || (await currentEvent(env));
  // Counted QSOs: this event, not deleted, not dupes.
  const W = 'event = ?1 AND deleted = 0 AND is_dupe = 0';
  const q = (sql) => env.DB.prepare(sql).bind(event);

  const [totalRes, bandRes, opRes, sectionRes, rateHourRes, recentRes, rate10Res, cumRes,
         pointsRes, stationsRes, modeRes, gotaRes, eventRes, radiosRes, byStationRes] =
    await env.DB.batch([
      q(`SELECT COUNT(*) AS total FROM qsos WHERE ${W}`),
      q(`SELECT band, COUNT(*) AS c FROM qsos WHERE ${W} GROUP BY band ORDER BY c DESC`),
      q(`SELECT operator, COUNT(*) AS c FROM qsos WHERE ${W} GROUP BY operator ORDER BY c DESC`),
      q(`SELECT section, COUNT(*) AS c FROM qsos WHERE ${W} AND section != '' GROUP BY section ORDER BY section`),
      q(`SELECT COUNT(*) AS cnt FROM qsos WHERE ${W} AND ts_epoch >= CAST(strftime('%s','now') AS INTEGER) - 3600`),
      q(`SELECT call, band, mode, operator, section, ts, station FROM qsos WHERE ${W} ORDER BY ts_epoch DESC LIMIT 20`),
      q(`SELECT COUNT(*) AS cnt FROM qsos WHERE ${W} AND ts_epoch >= CAST(strftime('%s','now') AS INTEGER) - 600`),
      q(`SELECT (ts_epoch / 1800) * 1800 AS bucket, COUNT(*) AS n
         FROM qsos WHERE ${W} AND ts_epoch > 0 GROUP BY bucket ORDER BY bucket`),
      q(`SELECT COALESCE(SUM(points),0) AS pts FROM qsos WHERE ${W}`),
      env.DB.prepare('SELECT v FROM meta WHERE k LIKE ? ORDER BY k').bind(`station:${event}:%`),
      q(`SELECT mode, COUNT(*) AS c FROM qsos WHERE ${W} GROUP BY mode ORDER BY c DESC`),
      q(`SELECT COUNT(*) AS cnt FROM qsos WHERE ${W} AND gota = 1`),
      env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind('event:' + event),
      env.DB.prepare("SELECT v FROM meta WHERE k LIKE 'radio:%' ORDER BY k"),
      q(`SELECT COALESCE(station,'') AS station, COUNT(*) AS c, COALESCE(SUM(points),0) AS pts,
                SUM(gota) AS gota, MAX(ts_epoch) AS last
         FROM qsos WHERE ${W} GROUP BY COALESCE(station,'') ORDER BY c DESC`),
    ]);

  const settings = eventRes.results[0] ? safeParse(eventRes.results[0].v) || {} : {};
  const powerMult = Number(settings.power_mult) || 1;
  const bonus = Number(settings.bonus) || 0;            // includes GOTA bonus
  const gotaBonus = Number(settings.gota_bonus) || 0;
  const qsoPoints = pointsRes.results[0]?.pts ?? 0;

  let running = 0;
  const cumulative = cumRes.results.map(r => {
    running += r.n;
    return { t: r.bucket, n: running };
  });

  const contest = settings.contest || (event.startsWith('WFD') ? 'WFD' : event.startsWith('SE-') ? 'GENERAL' : 'ARRL-FD');
  const general = contest === 'GENERAL';

  const stats = {
    updated: new Date().toISOString(),
    event,
    total: totalRes.results[0]?.total ?? 0,
    byBand: bandRes.results.map(r => ({ band: r.band, count: r.c })),
    byOperator: opRes.results.map(r => ({ operator: r.operator, count: r.c })),
    sectionsWorked: general ? [] : sectionRes.results.map(r => r.section).filter(s => VALID_SECTIONS.has(s)),
    // Special events: state, province or country, sent in the section field.
    states: general ? sectionRes.results.map(r => ({ state: r.section, count: r.c })) : [],
    rateLastHour: rateHourRes.results[0]?.cnt ?? 0,
    rateLast10: rate10Res.results[0]?.cnt ?? 0,
    qsoPoints,
    powerMult,
    bonus,
    gotaBonus,
    bonusLines: Array.isArray(settings.bonus_lines) ? settings.bonus_lines : [],
    score: general ? null : qsoPoints * powerMult + bonus,
    // Winter Field Day: power_mult carries (objective multipliers + 1), bonus is 0.
    contest,
    contestName: settings.contest_name || '',
    om: Number(settings.om) || 0,
    objectiveLines: Array.isArray(settings.objective_lines) ? settings.objective_lines : [],
    eventInfo: {
      call: settings.call || '', gotaCall: settings.gota_call || '', class: settings.class || '',
      section: settings.section || '', club: settings.club || '',
    },
    byStation: byStationRes.results.map(r => ({
      station: r.station, count: r.c, points: r.pts, gota: r.gota || 0, last: r.last || 0,
    })),
    gotaQsos: gotaRes.results[0]?.cnt ?? 0,
    recent: recentRes.results,
    cumulative,
    stations: stationsRes.results.map(r => safeParse(r.v)).filter(Boolean),
    radios: radiosRes.results.map(r => safeParse(r.v)).filter(Boolean),
    byMode: modeRes.results.map(r => ({ mode: r.mode, count: r.c })),
  };

  return json(stats, 200, {
    'Cache-Control': `public, max-age=0, s-maxage=${STATS_SECONDS}`,
    'Access-Control-Allow-Origin': '*',
  });
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}
