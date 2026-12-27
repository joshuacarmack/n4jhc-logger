# Field Day public dashboard (Cloudflare Worker + D1)

Moved here from `w4trc/w4trc-n1mm-dashboard` (deployed state as of Field Day 2026, commit 9314cac)
so the upload format and the D1 schema change together with the logger.

- Worker `w4trc-fieldday` on the **Webmaster@w4trc.org** Cloudflare account
- D1 database `fieldday` (`cc5d37b8-f4ad-40f6-8954-485b0a3116c3`), binding `DB`
- Routes: `POST /ingest`, `GET /api/stats[?event=FD2026]`, `GET /api/sections`, `GET /`

## Upload contract (what N4JHC Logger sends)

`POST /ingest`, `Authorization: Bearer <INGEST_SECRET>`, body `{ "events": [ ... ] }`, at most 500 events.
Any station with internet may upload; every op is safe to repeat and to arrive out of order.

| op | payload | effect |
|---|---|---|
| `event` | `event: { id: "FD2027", call, class, section, power_mult, bonus, ... }` | Saves the event's scoring settings, and shows it on the board if `chosen` (when the event was picked, in ms) is newer than the one showing. Without `chosen` it only sets the board until a logger has sent one. Sent when settings change, and every 10 minutes. |
| `upsert` | `qso: { id, rev, event, call, band, mode, operator, section, ts, ts_epoch, points, is_dupe, gota, station, class, freq }` | Insert or update by `id`. Applied only if `rev` is higher than stored (equal `rev` also applies unless the row is deleted). |
| `delete` | `id, rev, event` | Tombstone. A stale upsert with lower or equal `rev` cannot bring it back; a higher `rev` can. |
| `station` | `station: { id, operator, band, mode, ... }` | Heartbeat shown in `stats.stations`. Sent when it changes, and every 2 minutes. |
| `radiostate` | `radio: { nr, ... }` | Legacy N1MM agent op, still accepted. |

Field notes:

- `id`: the QSO's global ID (UUID), lowercased by the Worker.
- `rev`: must increase on every change to a QSO and be comparable across stations, e.g. the
  logger's hybrid logical clock packed into an integer (milliseconds × 1000 + counter).
- `ts`: UTC as `YYYY-MM-DD HH:MM:SS` (the page splits on the space). `ts_epoch`: Unix seconds.
- `points`: QSO points (CW/digital 2, phone 1); 0 or `is_dupe: 1` for dupes.
- `event`: optional per QSO; defaults to the current event.

`/api/stats` is cached for 10 seconds per Cloudflare location (not on `*.workers.dev`), so extra viewers
cost almost no database reads. A request with the ingest secret skips the cache.
Viewers get `Cache-Control: no-store`: Cloudflare turns the cached copy's `max-age` into 4 hours, which
would freeze the board in browsers. That rewrite doesn't happen in local dev, so after a deploy check that
the board's "Updated" time keeps moving on contest.w4trc.org.

Stats count only `event = current, deleted = 0, is_dupe = 0`.
`score = sum(points) × power_mult + bonus`, all from the `event` op.

## Develop and test

```sh
npm install
echo 'INGEST_SECRET=test-secret' > .dev.vars
npm run db:migrate:local
npx wrangler dev          # in one terminal
npm test                  # in another; runs test/smoke.mjs against localhost:8787
```

## Deploy (needs Joshua's go-ahead; touches the live database)

1. `npx wrangler login` with the Webmaster@w4trc.org account.
2. `npm run db:migrate:remote`. 0001 is a no-op on the existing database; 0002 adds columns and
   tags last year's 123 QSOs as `FD2026` (nothing is deleted).
3. `npx wrangler secret put INGEST_SECRET` with a new secret for 2027.
4. `npm run deploy`.

## Map and assets

`npm run assets` (run automatically before `dev` and `deploy`) copies `../assets/geo/sections.geojson`
(built by the logger's `scripts/build-section-map.js`) and Leaflet into `public/`, which the Worker
serves as static assets. The page draws real section borders and makes no third-party requests.

## Winter Field Day

The logger uploads WFD as event `WFD<year>` with `contest: "WFD"`, `contest_name`, `om` and
`objective_lines: [{label, om}]`; `power_mult` is om + 1 and `bonus` is 0, so the score formula is
unchanged. When `contest` is WFD the page labels the multiplier "Objectives", lists the objectives
instead of bonus lines, hides GOTA, and adds Mexico (MX) to the sections grid and map
(`assets/geo/mexico.geojson`, from world-atlas / Natural Earth).

## Special events

The logger uploads a special event as event `SE-<NAME>-<TAIL>` with `contest: "GENERAL"` and the event's
name in `contest_name`. Each QSO's `section` carries the state or province code, or a country.
`/api/stats` then returns `states: [{state, count}]`, an empty `sectionsWorked` and a null `score`, and the
page shows states instead of sections and no score, points or bonuses. No migration is needed. Names, cities
and notes are never uploaded, and the logger's everyday General log is not uploaded at all.

**Deploy the Worker before using a special event** with the dashboard set up: an older Worker shows it as a
Field Day board.

## Page

Score card: QSO points × power multiplier, bonus lines (from the logger's `event.bonus_lines`),
GOTA bonus, claimed score. Stations table: QSOs and points per station from `qso.station`, merged
with each station's heartbeat (green dot = seen in the last 5 minutes).
