# N4JHC Logger

A networked, offline-first ham radio logger built for W4TRC's ARRL Field Day operation.

- Runs natively on Windows and macOS (Electron).
- 4 to 5 stations sync peer to peer over the site wifi. There is no main station: every station keeps the full log in SQLite, so unplugging any one machine stops only that machine.
- Keeps logging with no LAN or no WAN, and catches up when the network returns.
- Field Day scoring, live dupe checking, an N3FJP-style sections grid and an offline section map.
- Call parking: type part of a call, press `//`, work another station, then bring the parked call back.
- Feeds the existing public dashboard ([w4trc/w4trc-n1mm-dashboard](https://github.com/w4trc/w4trc-n1mm-dashboard)) whenever internet is up.
- ADIF and Cabrillo export.

Later phases add rig control, a WSJT-X/FT8 feed, general-purpose logging and a web logger for nets.

## Status

Step 2 in progress: the single-station logger works (entry, dupes, call parking, scoring, sections grid, offline map, band/mode matrix, bonuses, ADIF and Cabrillo export, 10-minute ADIF backups). LAN sync and the dashboard uploader are step 3. See [docs/SPEC.md](docs/SPEC.md).

## Running it

Needs Node.js 22.13 or newer.

```bash
npm install
npm start          # run the app
npm test           # unit tests for rules, scoring, the log store and exports
npm run build:win  # Windows installer and portable EXE (in dist/)
npm run build:mac  # macOS DMG (run on a Mac)
```

The log is a SQLite file in the app's data folder (`%APPDATA%\n4jhc-logger` on Windows, `~/Library/Application Support/n4jhc-logger` on Mac). Set `N4JHC_DB` to use another file, for example a practice log.

## Keys

| Key | Does |
| --- | --- |
| Space | Next exchange field (Call, Class, Section) |
| Enter | Log the QSO (or save an edit) |
| Esc | Clear the entry line, or cancel an edit |
| `//` or F12 | Park the call being typed |
| Alt+1 to Alt+9 | Recall a parked call (what you were typing gets parked) |
| Click a log row | Edit that QSO |
| Ctrl+O (Cmd+O on Mac) | Operator menu; then 1 to 9 picks an operator, Esc closes |
| Type a frequency in kHz | Picks the band and warns if the frequency is outside the operator's privileges or the mode's segment |

Setup can be locked with a simple settings password (Setup tab). Operator, band, mode and day/night theme stay open to everyone; event and station setup, backups and removing operators need the password. It relocks 15 minutes after the last change.

## Code layout

- `src/core/` has the logic with no Electron in it, so it is unit tested: rules, bands and modes, sections, the SQLite log store with its change log, scoring, ADIF and Cabrillo.
- `src/main/` is the Electron main process and the preload bridge.
- `src/renderer/` is the UI (plain HTML, CSS and JS, Leaflet for the map).
- `assets/geo/` has the bundled US state and Canadian province shapes, so the map needs no internet. Sources: [us-atlas](https://github.com/topojson/us-atlas) (ISC) and [click_that_hood](https://github.com/codeforgermany/click_that_hood) (MIT).

## Plan

1. Spec and architecture (done, in review)
2. Core logger on one station
3. Multi-station LAN sync and the dashboard uploader
4. Field Day rehearsal with failure drills, then Windows and Mac installers
