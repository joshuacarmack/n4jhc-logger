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
| `event` | `event: { id: "FD2027", call, class, section, power_mult, bonus, ... }` | Sets the current event and its scoring settings. Send on startup and when settings change. |
| `upsert` | `qso: { id, rev, event, call, band, mode, operator, section, ts, ts_epoch, points, is_dupe, gota, station, class, freq }` | Insert or update by `id`. Applied only if `rev` is higher than stored (equal `rev` also applies unless the row is deleted). |
| `delete` | `id, rev, event` | Tombstone. A stale upsert with lower or equal `rev` cannot bring it back; a higher `rev` can. |
| `station` | `station: { id, operator, band, mode, ... }` | Heartbeat shown in `stats.stations`. |
| `radiostate` | `radio: { nr, ... }` | Legacy N1MM agent op, still accepted. |

Field notes:

- `id`: the QSO's global ID (UUID), lowercased by the Worker.
- `rev`: must increase on every change to a QSO and be comparable across stations, e.g. the
  logger's hybrid logical clock packed into an integer (milliseconds × 1000 + counter).
- `ts`: UTC as `YYYY-MM-DD HH:MM:SS` (the page splits on the space). `ts_epoch`: Unix seconds.
- `points`: QSO points (CW/digital 2, phone 1); 0 or `is_dupe: 1` for dupes.
- `event`: optional per QSO; defaults to the current event.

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

## Still to do

- Self-hosted map: replace the runtime fetches (unpkg Leaflet, CARTO tiles, third-party state
  outlines) with a section-level GeoJSON shared with the logger's offline map.
- Show `stations`, GOTA count and the score breakdown on the page.
