# N4JHC Logger: Field Day spec

Drafted 2026-12-19. This is the repo copy of the working spec doc; the doc is edited first and this file is refreshed from it.

## Goals and scope

A networked, offline-first logger for W4TRC's ARRL Field Day, running on 4 to 5 Windows and Mac stations over local wifi, with or without internet. It takes the sections view and map from N3FJP, networked multi-station logging from N1MM+ (without a file share), and replaces last year's N1MM agent by feeding the existing dashboard directly.

**Phase 1 (Field Day), must have**

- Fast QSO entry with live dupe checking by band and mode
- Call parking
- Field Day scoring, sections grid, offline section map
- Peer-to-peer sync, no main station
- Logging continues with LAN or WAN down, catches up after
- Live upload to the existing Cloudflare dashboard when internet is up
- ADIF and Cabrillo export
- Windows and macOS installers
- Added December 2026: true ARRL section borders on the map, rate meter, Icom IC-7300 over USB CI-V (frequency and mode follow, F1–F8 CW messages through the radio keyer, F1–F8 play voice memories T1–T8 in phone), Stream Deck buttons through a local HTTP link on 127.0.0.1:47820 with a per-station key

**Later phases**

- Phase 2: other radios (Yaesu, Kenwood, Elecraft CAT), WSJT-X/FT8 contact feed
- Phase 3: general-purpose logging, web logger for club nets

## Field Day rules

Based on the 2026 rules (revised 2026-03-01, unchanged from 2025): https://www.arrl.org/field-day-rules. Rules live in one config file per year.

| Rule | Logger behaviour |
| --- | --- |
| Exchange: class + section (3A TN); DX sends class + DX | Two exchange fields, section validated against the cached ARRL/RAC list |
| Dupes: once per band per mode; voice modes are one group, non-CW digital one group | Live dupe check on band + mode group (Phone, CW, Digital) across all stations |
| QSO points: phone 1, CW 2, digital 2 | Scored on entry |
| Power multiplier: x5 (<=5 W battery/solar), x2 (<=100 W, or 5 W on mains/generator), x1 (>100 W) | Set once in event setup |
| Bands: 160, 80, 40, 20, 15, 10 m, 50 MHz and up | Band picker limited to these |
| One signal per band/mode at a time | Warn when two stations share a band + mode group |
| GOTA station, own callsign | Station role; GOTA QSOs tracked separately, 5 bonus points each, not multiplied |
| Free VHF station (A and F) | Station role, excluded from transmitter count |
| Bonus points | Bonus checklist screen with running total |
| Submission: dupe sheet or Cabrillo, plus web entry summary | Cabrillo export, dupe sheet, summary page |

Event setup holds club call, GOTA call, class, section, power level, Worker URL and ingest secret; every station picks these up over the LAN.

## Screens and operator features

**Entry window** (keyboard only)

- Call, Class, Section. Band and mode from station setting (radio in phase 2).
- Space/Tab forward, Enter logs, Esc clears.
- Dupe flag, worked-on-other-bands hints, partial matches while typing.
- Section accepts abbreviation or full name.
- Operator signs in per station; every QSO records the operator.

**Call parking**

- Type part or all of a call, then `//` (or F12): the call moves to a parked list and the entry line clears.
- Up to 9 parked calls, numbered, with time parked.
- Alt+1 to Alt+9 recalls one; logging it removes it.
- Survives restart, expires after 30 minutes.

**Views**

- Sections grid by division, worked sections lit, "needed" filter
- Offline section map
- Band x mode-group matrix
- Network panel: stations, operators, band/mode, last seen, sync state
- Score panel: QSOs, points, multiplier, bonus, 10/60-minute rates
- Log view with edit and delete (synced)

## Architecture and sync

No main station. Every station is an equal peer holding the whole log.

**Stack**

- Electron (Node main process), Windows installer/portable EXE and macOS DMG
- SQLite per station (better-sqlite3), WAL mode, full sync on every write
- Leaflet map from bundled files

**Sync**

- Every change (new QSO, edit, delete) is an entry in an append-only change log: random ID, origin station, per-station sequence number, timestamp.
- Discovery by UDP broadcast on the LAN (port 47811), with a manual IP list fallback.
- Peers pull from each other over HTTP (port 47812), sending "I have station N up to change X" and getting back only what is missing. Requests and responses are signed with HMAC-SHA256 under the event key. A local change sends a UDP poke so peers pull at once.
- Concurrent edits: later change wins. Deletes are kept as markers.
- A shared event key keeps other loggers on the same wifi out.
- Event settings, operators, bonuses, the settings password and the dashboard link are shared settings with a version; the newest wins on every station.

**Failure cases**

| What fails | What happens |
| --- | --- |
| One station unplugged | Others continue; it catches up on boot |
| Wifi down for everyone | Each station logs locally; dupes from the split are flagged after sync and kept |
| Starlink/WAN down | No effect on logging; uploads queue |
| Router loses power | Same as wifi down; UPS on router and Starlink recommended |
| Laptop dies seconds after a QSO | That QSO may be lost if not yet synced (sync runs within about a second) |
| Station clock wrong | Peers warn when a clock is more than 60 s off |
| Disk or laptop lost | Every station has the full log; ADIF backup every 10 minutes to a chosen folder |

## Public dashboard

The Cloudflare Worker + D1 dashboard lives in this repo under `dashboard/` (moved from w4trc/w4trc-n1mm-dashboard in PR #1, not yet deployed). The full contract is in `dashboard/README.md`.

- `POST /ingest`, `Authorization: Bearer <INGEST_SECRET>`, body `{events: [...]}`, at most 500 events. Every op is safe to repeat and to arrive out of order.
- `event`: `{ id: "FD2027", call, class, section, power_mult, bonus }`, sent at startup and when settings change.
- `upsert`: `qso: { id, rev, event, call, band, mode, operator, section, ts, ts_epoch, points, is_dupe, gota, station, class, freq }`, applied only when `rev` is higher than stored.
- `delete`: `{ id, rev, event }`, a tombstone a stale upsert cannot undo.
- `station`: heartbeat `{ id, operator, band, mode }`.
- `rev` = the change version packed as an integer (ms x 1000 + counter): rises on every change, comparable across stations.
- `ts` = UTC `YYYY-MM-DD HH:MM:SS`; `ts_epoch` = Unix seconds.
- Every station with internet uploads; the Worker keeps one row per QSO ID. Per-station queue of unconfirmed changes, batched with backoff.
- Dashboard score = sum(points) x power_mult + bonus, counting only QSOs not deleted and not dupes.

## Exports and offline data

- ADIF 3 (whole log, per station, per operator)
- Cabrillo 3.0, `CONTEST: ARRL-FD` (doubles as the dupe sheet)
- Summary matching the ARRL web entry form
- Section list from the dashboard's `sections.json`
- Map shapes shipped in the app, drawn without tiles. The current dashboard loads state/province outlines and tiles from the internet and colours whole states; the logger needs true section borders for multi-section states (CA, NY, FL, TX, PA, WA and others), built once from county outlines grouped by ARRL section county lists.

## Decisions

- 2027 entry: 3A TN, probably a free VHF station, no GOTA station.
- Modes: phone, CW and digital all run, so the WSJT-X feed matters.
- Dashboard Worker: lives in this repo under `dashboard/`.
- Installers: no code signing; Joshua installs on his own laptops ahead of time.
