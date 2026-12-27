# N4JHC Logger

A networked, offline-first ham radio logger built for W4TRC's ARRL Field Day operation.

- Runs natively on Windows and macOS (Electron).
- 4 to 5 stations sync peer to peer over the site wifi. There is no main station: every station keeps the full log in SQLite, so unplugging any one machine stops only that machine.
- Keeps logging with no LAN or no WAN, and catches up when the network returns.
- Field Day scoring, live dupe checking, an N3FJP-style sections grid and an offline section map.
- Call parking: type part of a call, press `//`, work another station, then bring the parked call back.
- Feeds the existing public dashboard ([w4trc/w4trc-n1mm-dashboard](https://github.com/w4trc/w4trc-n1mm-dashboard)) whenever internet is up.
- ADIF and Cabrillo export.
- Rate meter per station and operator.
- Bonus checklist with proof notes, and a printable submission summary for the ARRL entry form (Score tab).
- Club recap as a Markdown post with a sections map, ready to drop into w4trc.org's `src/content/posts` (Score tab).
- Big needed-sections board in its own window for a second screen or TV (Sections tab › Big needed view, F11 for full screen).
- Visitor screen for a TV or spare laptop: full-screen map, score, rate and latest contacts in plain words, with no internet needed (see below).
- Icom IC-7300 over USB: frequency and mode follow the radio, F1 to F8 send CW messages, play the radio's voice memories or speak phone messages with the computer's own voice (no internet needed), and a Stream Deck can trigger them. Kenwood radios (TS-480, TS-590S, TS-590SG, TS-890S, TS-990S, TS-2000) work the same way.

- Printable QSL card labels (Avery 5160 to 5163), a QSL card list and a contact report, as PDFs made offline (Setup › Print and QSL).
- Special event and everyday logging with signal reports, name, city, state and notes, each event in its own log.

Later phases add more radios.

## Status

Steps 1 to 3 are done: the logger works on one station, syncs across stations on the LAN, and uploads to the public dashboard. Since then: true ARRL section borders on the map, a rate meter, IC-7300 CW and voice messages, and Stream Deck buttons. Step 4 (a Field Day rehearsal on real laptops and the installers) is next. See [docs/SPEC.md](docs/SPEC.md).

## Winter Field Day

Setup › Event › Contest switches every station between ARRL Field Day and Winter Field Day (WFDA). Each contest keeps its own log in the same file, so switching back brings the other log back; logs from before this option count as ARRL Field Day 2026.

In Winter Field Day the logger checks the class as a number plus H, I, O or M (like 2O), accepts MX as a location, warns that FT8/FT4 are not allowed (they score 0 and stay out of the Cabrillo file), and scores QSO points × (objective multipliers + 1). Six bands, twelve bands, multiple modes and QRP are worked out from the log and the Power setting; the other objectives are ticked on the Score tab with a proof note. Cabrillo uses `CONTEST: WFD`. Rules: [WFDA 2027 rules, version 3](https://winterfieldday.org/downloads/2027-rules-v3.pdf) (04 Oct 2026), checked against the logger on 2026-12-20.

## Special events and general logging

Setup › Event › **New special event** takes a name and the callsign used on the air, starts an empty log and switches every station to it. The **General log** in the same list is always there for everyday contacts. Each event's contacts stay in the same file, tagged with the event, so switching back brings any log back. The special event's callsign is kept with the event; the club's Field Day call does not change.

- Only the callsign is required. Signal reports start at 59 or 599; name, city, state or country, and notes are optional. "Tennessee" becomes TN.
- No scoring and no dupes. A call already in this event's log shows who they were.
- 60, 30, 17 and 12 m are available here and stay out of the contests.
- Export ADIF from Setup › Backups and export. A country typed in the state box goes at the end of ADIF's QTH, because its STATE field only takes state and province codes.
- The public dashboard switches to the special event and shows callsigns, bands, operators, stations and states, with no score. Names, cities and notes are never uploaded, and neither is the General log. The dashboard Worker has to be deployed with this version first. The network admin page shows names too, behind its password.
- Setup › Print and QSL makes QSL labels, a list of who to send cards to, and a contact report as PDFs. The label sheets are US Letter; print them at Actual size, with a test on plain paper first.
- Every station must run a version with this feature. An older one treats the event as Field Day; contacts it received by sync are complete once it is updated.

## Parks on the Air

Setup › Event › **New Parks on the Air log** takes our park number, the callsign on the air and the state, and starts a log that works like a special event log, plus:

- **Their park** in the entry line for park-to-park. `2169`, `us2169` and the old `K-2169` all become US-2169; separate several parks with spaces.
- A count toward the 10 contacts needed in one UTC day. A station counts once per day, band, mode and park; repeats stay in the log, crossed out.
- **POTA upload file** on the Totals tab: one ADIF file for each of our parks, named like `W4TRC@US-2169-20270410.adi`, with a line for each of their parks. Upload it under My Log Uploads at pota.app. A club log has to go up from the club's own POTA account, with an operator on every contact.
- It never goes to the public dashboard.
- Park numbers are checked for their form only. The logger has no list of parks, so it can't tell you a number is the wrong park.

Rules checked on 2026-12-22: [POTA rules](https://docs.pota.app/docs/rules.html), [ADIF for POTA](https://docs.pota.app/docs/activator_reference/ADIF_for_POTA_reference.html), [park to park](https://docs.pota.app/docs/activator_reference/park_2_park.html).

## Installing

Download the installers from the repository's **Releases** page. The app checks GitHub quietly (at start and every 6 hours, only when the internet works) and shows a one-line notice when a newer version is out; On an installed Windows copy it also downloads the new version in the background and installs it only when you click **Restart and install** or close the logger (Setup › Updates can turn that off), never while operating. Mac and the portable exe can't update themselves, so they show the notice and a Download button. Turn the check off in Setup › Updates. To publish a new one: in [CHANGELOG.md](CHANGELOG.md) rename **Unreleased** to the new version and date, bump `version` in package.json to match, then Actions › Build installers › Run workflow with **Publish a GitHub Release** ticked (or push a `v<version>` tag). Windows and Mac build side by side without waiting for each other: the release goes live as soon as the Windows files are up, and the Mac files are added when the Mac build finishes. A plain run only builds test installers, kept for 30 days under the run's Artifacts.

- **Windows:** `N4JHC-Logger-Setup-<version>.exe` installs for the current user; `N4JHC-Logger-Portable-<version>.exe` runs without installing. The app is not code signed, so SmartScreen warns the first time: click **More info › Run anyway**. When the firewall asks, allow **Private networks**. For the IC-7300, install Icom's USB driver.
- **Mac:** `N4JHC-Logger-<version>-mac.dmg` (Intel and Apple Silicon). It is not notarized, so the first time right-click the app and choose **Open**, or use System Settings › Privacy & Security › **Open Anyway**. Allow incoming connections when asked. If the radio's port doesn't appear, install the Silicon Labs CP210x USB driver.

## Multi-station setup

1. On every station, open Setup and enter the same **event key** (any phrase). Stations then find each other on the wifi by UDP broadcast and sync on their own. If the wifi blocks broadcast, list the other stations' IP addresses under Manual peers.
2. On one station, set the event details, operators, settings password and the dashboard Worker URL and ingest secret. These are shared settings, so they reach every station.
3. The Network tab shows each station, its operator, band and mode, and when it was last heard. While settings are locked, operators see only that and the dashboard's on/off state; addresses, ports, sync errors, Upload now and the admin dashboard link need the settings password. It warns when two stations sit on the same band and mode, or a station's clock is more than 60 seconds off. It also shows the dashboard upload status.

The first time the app starts on Windows, the firewall asks whether to allow it on the network: allow **Private networks**. Sync uses TCP port 47812 and UDP port 47811.

Every station keeps the whole log, so any station can be unplugged: the others carry on, and it catches up when it comes back. Every station with internet uploads to the dashboard, and the Worker keeps one copy of each QSO.

### Battery warning

When a station's computer loses outside power, a bar across the top of that logger says so at once, with the charge and time left when the computer reports them. It gets more urgent at 30% and turns red at 15%. **OK** hides it until the next step; a badge at the top stays until the power is back. It is silent on purpose: with the radio as the computer's sound device, a beep could go on the air. The admin dashboard also lists stations on battery. The steps are in `src/core/power.js`.

### Ready check

Before the event, turn every station on, connect the radios and open the **Ready check** tab on any of them. Each station gets a row: on, newest version, synced, same event, settings password set, radio connected, dashboard connected. Below it is what to fix (✗) and what is worth a look (⚠), such as a station with no radio set up. **Check again** also asks GitHub for the newest version. Stations heard in the last 60 days stay listed when they are off; **Remove** takes one off until it comes back. The next contest's dates come from `EVENT_CHOICES` in `src/core/rules.js`. Error details show only while settings are unlocked.

### Visitor screen

**Visitor screen** on the Sections, Map or States tab opens a full-screen board for guests: the map filling in, contacts, score, the last hour, the latest contacts with place names, and who is on the air. It reads this station's own log, so it needs no internet.

- **TV on a logging PC:** connect the TV as a second screen (extended, not mirrored) before opening it, and it goes there by itself.
- **Spare laptop:** install the logger, set the same event key so it syncs, leave the operator signed out and open the visitor screen. The other stations then don't warn about sharing its band.
- Esc closes it, F11 switches full screen. It keeps the display awake and follows the station's Day or Night theme.

### Log check

After the event, once every station has synced, open the **Log check** tab before exporting. It lists likely typing mistakes in a contest log: odd callsigns, one station with two sections or classes, almost identical calls with the same exchange, a section that doesn't fit the callsign, a class over 20 transmitters, a frequency outside the band, our own callsign, and contacts outside the event's hours. Fix one with **Edit**, or press **Looks right** to keep it as logged; that is shared by every station and can be undone. It never changes the log or blocks an export. The rules are in `src/core/log-check.js`.

### Logging from a tablet or phone

A spare for when a laptop dies: a simple entry page in the browser of a tablet or phone, served by the logger over the event wifi. No internet, no app to install.

1. In Setup › Tablet, tick **Allow logging from a tablet or phone**. It is off until you do, and applies to every station (all of them need this version).
2. On the tablet, scan the QR code there, or open `http://<any station's IP>:47813/log` and type the six-digit tablet code. Pick the operator, band and mode, and log.

- Contacts go into the shared log at once, under the tablet's own name and operator. The page checks for dupes, warns when another station is on the same band and mode, and can correct or delete what that tablet logged. It works for contests, special events and Parks on the Air.
- If the station it uses goes down, the page moves to another one by itself. While none answers it keeps contacts on the tablet, with their times, and sends them later. Keep the page open then: it can't be reloaded until a station is back.
- It has no radio control, so set band and mode by hand.
- Anyone on the wifi with the code can log. **New code** shuts out tablets using the old one. The code travels unencrypted, like the rest of the station traffic.

### Network admin dashboard

Every station also serves a read-only admin page on **TCP 47813**: every computer (host, OS, IPs, CPU, memory, battery or AC, app version, uptime, radio, backup), a who-can-reach-whom mesh with round-trip times, per-link counters (pulls, failures, bytes, changes, clock difference), how many changes each station is missing, sync traffic for the last hour, refused requests from stations with the wrong event key, admin logins, a merged event log, every contact in the log with search and filters (band, mode, station, operator, dupes), and who edited or deleted contacts, with the old and new values. The station you open it on asks the others for their status over the signed sync link, so one address shows the whole network.

- On the wifi: open `http://<any station's IP>:47813/` in any browser (Mac, phone, laptop). The Network tab lists this station's addresses and has an **Open admin dashboard** button.
- From away: install [Tailscale](https://tailscale.com/download) on one logging PC and on your Mac, sign both into your tailnet, then open `http://<that PC's 100.x Tailscale IP>:47813/`. The Network tab marks the Tailscale address. Traffic is encrypted by Tailscale; nothing is opened to the internet.
- Log in with the settings password (or the event key if no settings password is set). Sessions last 12 hours; five wrong tries in a minute locks out that address for a minute.
- It changes nothing. To turn it off on a station, untick it in Setup › Network. On Windows, the firewall prompt covers it when you allow Private networks; for Tailscale, allow it on that network too if Windows asks.

## Radio, CW and voice messages (Icom IC-7300)

1. Plug the radio's USB cable in. On Windows, install Icom's USB driver (from icom.co.jp or icomamerica.com) so the radio shows up as a COM port.
2. On the radio: Menu › Set › Connectors › CI-V: **CI-V USB Port: Unlink from [REMOTE]**, **CI-V USB Baud Rate: 19200**, **CI-V Address: 94h**. For CW the radio needs **BK-IN** (break-in) on or it only plays sidetone; the logger turns semi break-in on by itself before keying (Setup › Radio › Break-in to change that).
3. In the logger: Setup › Radio, tick **Use a radio**, pick the port. Radio settings are per station and need no settings password. The radio bar under the entry line shows the frequency and mode; with **follow the radio** on, band, mode and kHz track the radio.
4. The **Keyer** tab shows all eight messages as big buttons with exactly what each will send (CW text with the call filled in, or the voice memory number), plus Stop, keyer speed and a box for any CW text. F1 to F8 send the same messages from anywhere. In CW the radio's own keyer sends the text (CQ, exchange, TU, and so on; `{MYCALL}` `{MYCLASS}` `{MYSECT}` `{CALL}` `{OP}` fill in). In phone, F*n* plays the radio's voice memory T*n*: record them first on the radio's VOICE screen (MENU › VOICE, in SSB mode). Esc stops sending; PgUp and PgDn change the keyer speed.
5. **Synthesized voice (no recording):** Setup › Radio › Phone messages › **Synthesized voice**. The logger speaks each message's *Spoken* text with the computer's built-in text to speech (Windows voices, or macOS `say`; works offline), spells calls phonetically ("Whiskey Four Tango Romeo Charlie"), says the section by name, keys the radio over CI-V and plays the sound into the IC-7300's USB audio. On the radio: Menu › Set › Connectors › MOD Input › **DATA OFF MOD: MIC,USB** (or USB) and USB MOD Level about 50%. Pick the radio's sound device (**USB Audio CODEC** on Windows) in the same setup. For a voice that sounds like a person, download one of the **Natural voices** listed there (Piper neural voices run by sherpa-onnx on the computer; about 67 MB each, once per station, then offline). With synthesized voice on, "Enter sends messages" works in phone too, and the Keyer tab has a box to say any text. Messages are shared by every station and edited in Setup (password).

### CW reader

The **CW reader** tab turns the CW the radio receives into text. It listens to the radio's receive audio (the IC-7300 sends it over the same USB cable; pick **USB Audio CODEC** if it isn't found by itself), finds every CW signal inside the radio's filter, and reads each one at its own speed, 9 to 48 WPM. The station at the radio's CW pitch also shows in a line under the entry boxes. Click a call, or a class and section, to put it in the entry line. Each call is marked new or dupe, and calls heard twice, or after CQ or DE, stay listed for 15 minutes.

- On the radio: Menu › Set › Connectors › ACC/USB Output Select **AF** (the default). Set **CW pitch** in the tab to match the radio, 600 Hz unless you changed it.
- It covers what the radio is receiving, not the whole band: about 1.2 kHz with the IC-7300's default FIL1 in CW.
- **Wide scan** (IC-7300) covers more and lists who is calling CQ, with a click to tune there. Over CI-V the logger sets ACC/USB Output Select to **IF** and the mode to AM FIL1 (9 kHz) or FM FIL1 (15 kHz), reads the 12 kHz IF signal, and puts the settings back afterwards. It can't send while scanning. Checked on a real IC-7300 with a dummy load: the IF signal is centered on 12 kHz and not flipped, 9.4 kHz wide in AM and 14.5 kHz in FM. **Frequencies wrong?** measures the direction again by tuning 250 Hz up and back. Not yet tried with an antenna.
- The frequency shown assumes the radio's normal CW side (LSB on Icom, USB on Kenwood).
- It pauses while the logger sends. It never sends and never logs by itself: Field Day rules don't allow fully automated contacts.
- Not yet tried on a real radio.

### Kenwood

In Setup › Radio pick **Kenwood** and the port. The logger finds the speed and the model (TS-480, TS-590S, TS-590SG, TS-890S, TS-990S, TS-2000) by itself. On Windows the USB models need Kenwood's virtual COM port driver; the TS-480 and TS-2000 need a USB to RS-232 adapter and a straight cable. Close other programs that use the radio.

- The radio's own voice memories number three on the TS-480 and TS-2000, four on the TS-590, six on the TS-890S and TS-990S, and are an optional unit on some models. The other F-keys need synthesized voice.
- Synthesized voice on the TS-590 and up: set the radio's data audio source to USB. The older two need an audio cable to the radio.
- Written from Kenwood's command guides and tested only against a pretend radio. The TS-2000's CW stop and voice memories are assumed to match the TS-480's.

Other Icom radios that use CI-V (IC-7610, IC-705, IC-9700) should work with their own CI-V address; only the IC-7300 has been designed for.

### Stream Deck

The logger listens on `http://127.0.0.1:47820` (this computer only). Setup › Stream Deck lists one address per button, each with this station's key, for example `http://127.0.0.1:47820/api/macro/1?key=…` for F1 (CQ). In the Stream Deck app, use a **Website** action with **GET request in background** ticked, or a Web Requests plugin, and paste the address. `/api/stop` stops sending, `/api/voice/1` to `/api/voice/8` play a voice memory in any mode, and `/api/say?text=…` speaks any text with synthesized voice. A simpler option is a **Hotkey** action that presses F1 to F8 while the logger window is in front.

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
| Esc | Stop the radio sending; otherwise clear the entry line, or cancel an edit |
| F1 to F8 | Send CW message, or in phone play voice memory T1 to T8 or speak the message |
| PgUp / PgDn | Keyer speed up or down 2 WPM (CW) |
| Enter (CW, radio connected) | Enter sends messages: empty call box sends CQ; a partial call with `?` (like `K4?`) sends it as typed, then the `?` is cleared from the box (the `?` button left of the call box does the same with a click); a call sends their call and our exchange and jumps to Class; a full exchange logs and sends TU. Turn off on the Keyer tab. |
| `//` or F12 | Park the call being typed |
| Alt+1 to Alt+9 | Recall a parked call (what you were typing gets parked) |
| Click a log row | Edit that QSO, including its time (UTC) and operator (the Find box above the log searches the whole log); edits and deletes reach every station |
| Ctrl+O (Cmd+O on Mac) | Operator menu; then 1 to 9 picks an operator, Esc closes |
| Type a frequency in kHz | Picks the band and warns if the frequency is outside the operator's privileges or the mode's segment |

Setup can be locked with a simple settings password (Setup tab). Operator, band, mode and day/night theme stay open to everyone; event and station setup, backups and removing operators need the password. It relocks 15 minutes after the last change.

## Code layout

- `src/core/` has the logic with no Electron in it, so it is unit tested: rules, bands and modes, sections, the SQLite log store with its change log, scoring, ADIF and Cabrillo.
- `src/rig/` talks to the radio (`icom.js` for CI-V, `kenwood.js`, on a shared `serial-rig.js`) and fills in the F1 to F8 messages. `test/fake-ic7300.js` and `test/fake-kenwood.js` are pretend radios; run with `N4JHC_FAKE_RIG=1` and pick port FAKE to try it without one.
- `src/net/` is LAN sync, the dashboard uploader, the admin dashboard server and the tablet page's side of the logger (`tablet.js`, on the same port); `src/admin/` and `src/tablet/` are the pages themselves.
- `src/main/` is the Electron main process and the preload bridge.
- `src/renderer/` is the UI (plain HTML, CSS and JS, Leaflet for the map).
- `build/icon.svg` is the app icon (`build/icon-small.svg` is a simpler drawing for 32 pixels and under). After changing either, `npm run build:icons` redraws the Windows, Mac and admin page icon files.
- `assets/geo/sections.geojson` has the ARRL section shapes, so the map needs no internet. `npm run build:map` rebuilds it from US counties ([us-atlas](https://github.com/topojson/us-atlas), ISC), the county lists in `src/core/section-counties.js` (from ARRL's section boundary pages) and Canadian provinces ([click_that_hood](https://github.com/codeforgermany/click_that_hood), MIT).

## Plan

1. Spec and architecture (done, in review)
2. Core logger on one station
3. Multi-station LAN sync and the dashboard uploader
4. Field Day rehearsal with failure drills, then Windows and Mac installers
