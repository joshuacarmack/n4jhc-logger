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

Planning. See [docs/SPEC.md](docs/SPEC.md).

## Plan

1. Spec and architecture (done, in review)
2. Core logger on one station
3. Multi-station LAN sync and the dashboard uploader
4. Field Day rehearsal with failure drills, then Windows and Mac installers
