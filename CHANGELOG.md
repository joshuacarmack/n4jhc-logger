# Changelog

What changed in each release of N4JHC Logger. The release job copies a
version's section into its GitHub Release, and the app shows it in the update
notice, so write for operators: what they will notice, in plain words.

To release: add your changes under **Unreleased** as you go. When releasing,
rename that heading to the new version and date (`## 0.1.4 - 2026-12-21`),
bump `version` in package.json to match, and run the release workflow.

## 0.1.18 - 2026-12-28

- Fixed: copying the logger's data folder to another laptop could make other stations miss contacts, because both laptops used the same station identity. A copy now becomes its own station. Copies already in use sort themselves out when they meet on the network, and so does a log put back from a backup. Give the copy its own station name in Setup.
- Fixed: opening the logger twice on one computer ran two copies on the same log. The second one now just brings up the first.
- Fixed: when two stations added operators or bonus claims at the same moment, or while the network was split, one of the changes was lost. Both now count, once every station has this version.
- Closing the logger no longer installs an update during the contest, or within 12 hours of the last contact. **Restart and install** still does it right away.
- An Icom radio now shows as connected only once it has answered. On a wrong port or CI-V address the logger says so, and keeps trying.
- New digital modes: PSK63, JS8, Olivia, MFSK, Contestia and Thor.
- Fixed: pressing Enter twice at the same instant could log a contact twice.
- The edit history shows changes to the other station's parks.
- Exported file names work for a callsign with a slash, such as W4TRC/P.
- A network address that never answers leaves the station list after 2 minutes, unless it is under Manual peers.
- The CW reader tries again by itself when the sound device doesn't start.

## 0.1.17 - 2026-12-27

- New: log from a tablet or phone, as a spare if a laptop dies. Turn it on in Setup › Tablet, scan the QR code with the tablet, and log in its browser. It uses the event wifi and needs no internet and no app.
  - Contacts go into the same log as every station's, with dupe checks and the same band and mode warning. Tap a contact to correct or delete it.
  - If the station it is connected to goes down, the tablet moves to another one by itself. With no station at all it keeps contacts and sends them later, with the right times. Keep the page open while it waits.
  - It is off until you turn it on, and takes a six-digit code. Update every station before using it.

## 0.1.16 - 2026-12-27

- Fixed: connecting to a radio turned on a control line (DTR) on the USB port. A radio set to transmit or key CW from that line could have gone on the air as soon as the logger connected. The logger now leaves it off.
- The wide scan has been tried on a real IC-7300, though only without an antenna so far. Its frequencies are right, so the first scan no longer moves the dial to measure them.
- The wide scan tells you when the radio's manual notch (MN) is on. The notch hides stations near the dial, and in CW it can silence the station you tuned to.

## 0.1.15 - 2026-12-23

- New wide scan in the **CW reader** tab, for an Icom IC-7300: a list of who is calling CQ around your frequency, like the one in WSJT-X. Press **Start wide scan** and the logger reads about 9 kHz of the band at once (15 kHz with the FM setting), over the same USB cable.
  - Each station shows its frequency, speed and strength, and whether it is new or a dupe. Click one and the radio goes to it in CW with the call filled in. The list stays, so you can click the next one.
  - While it scans, the radio is in AM or FM. It sounds different and the logger won't send. The logger puts the mode, filter and USB setting back when you click a station, stop the scan or close the logger.
  - The first scan takes a few seconds longer: the dial moves a little and comes back while the logger works out frequencies.
  - WSJT-X on the same radio can't decode while a scan is on.
  - Not yet tried on a real radio. If clicking a station lands in the wrong place, press **Frequencies wrong?**.

## 0.1.14 - 2026-12-22

- Fixed: an Icom radio could stay transmitting after a voice message if a command got lost on the USB cable. The logger now checks with the radio that it has stopped, keeps trying until it has, and tells you if it can't. Stop, closing the logger and plugging the cable back in all try again too. Kenwood radios also keep trying when you press Stop.
- Fixed: Stop (or Esc) now cancels a voice message that is still being prepared. Before, it went out anyway a moment later.
- Fixed: after restarting a computer whose clock was behind, edits and deletes of earlier contacts were ignored.
- Fixed: picking a band could jump back to the old one when a frequency from that band was still in the kHz box. The old frequency is now cleared.
- You can correct a contact's time and operator: click the contact and change **Time (UTC)** or **Operator**. The change reaches every station and shows in the edit history.
- Public dashboard: once the dashboard itself is updated too, a logger left on another event can no longer switch the board to it. The board will show the event picked last in Setup. The logger also uploads far less when nothing has changed.
- New CW reader: the logger can read Morse code from the radio's receive audio and show it as text. Turn it on in the new **CW reader** tab. With an IC-7300 it uses the same USB cable, nothing else to buy. It works out each station's speed by itself and needs no internet.
  - A line under the entry boxes shows what the station you're tuned to is sending. Click a call, or a class and section, to put it in the entry line.
  - The tab shows every CW signal inside the radio's filter at once, with its frequency and speed, and marks each call new or dupe. **Calls heard** keeps the last 15 minutes. A wider CW filter on the radio shows more stations. It can't see the whole band, only what the radio is receiving.
  - It never sends and never logs by itself. Computers misread weak or crowded signals, so check by ear before you log.
  - Not yet tried on a real radio. On a Mac, say yes when it asks to use the microphone: that is how it hears the radio.

## 0.1.13 - 2026-12-22

- Kenwood radios work too: TS-480, TS-590S, TS-590SG, TS-890S, TS-990S and TS-2000. In Setup › Radio pick **Kenwood** and the port, and the logger finds the model and speed by itself. Band, mode and frequency follow the radio, F1 to F8 send CW, and in phone they play the radio's voice memories or speak the message. Not yet tried on a real Kenwood, so test yours before an event.
- Parks on the Air: a log for activating a park. Start one in Setup › Event › New Parks on the Air log with the park number, callsign and state.
  - The top bar counts toward the 10 contacts you need in a UTC day, and the Totals tab shows every day at the park.
  - **Their park** in the entry line is for park-to-park contacts. The number alone is enough for a US park (2169 becomes US-2169), and you can type several.
  - It tells you when you already worked someone today on the same band and mode, because POTA counts that once.
  - **POTA upload file** on the Totals tab makes the file for pota.app, or one file per park if you are in several at once.
  - F1 calls CQ POTA and F8 sends your park number. These messages are separate from the Field Day and special event ones.
  - It is not sent to the public dashboard. Update every station before using it.
- Fixed: for a special event, the Ready check said the public dashboard was not used, even when it was set up.
- Battery warning: when a station's computer loses outside power, a bar across the top tells the operator right away, with the charge and about how long is left. It gets more urgent at 30% and turns red at 15%. **OK** hides it until the next step, a small battery badge stays at the top, and both go away when the power is back. It makes no sound, so nothing can go out over the radio.

## 0.1.12 - 2026-12-21

- New Visitor screen for a TV or spare laptop: a full-screen board with the map filling in, contacts, score, the last hour, the latest contacts and who is on the air, in plain words for guests. It works with no internet. Open it with the **Visitor screen** button on the Sections or Map tab (States tab for special events). If a second screen is connected it goes there; Esc closes it.
- A spare laptop that only shows the visitor screen, with no operator signed in, doesn't set off the same band and mode warning. Update every station for this.
- Fixed: Ontario stayed grey on the club recap's sections map even when it was worked.
- New Log check tab for contest logs, to run after the event and before you submit. It lists contacts that look like typing mistakes, each with an Edit button: callsigns that don't look complete, one station logged with two different sections or classes, two almost identical calls that sent the same exchange, a section that doesn't fit the callsign (a Canadian call in TN), a frequency outside the band, our own callsign, and contacts from before or after the event. If the log is correct, press **Looks right** and it stops asking on every station. The Score tab and the export page say how many are left. Nothing is changed or blocked for you.
- Fixed: after editing a contact, its frequency stayed in the kHz box and went into the next contact logged.

## 0.1.11 - 2026-12-21

- The logger has its own icon instead of the Electron one: a white antenna tower on blue, standing on a logged contact. You'll see it on the installer, the desktop and Start menu shortcuts, the taskbar and the Mac Dock, and on the browser tab of the admin dashboard.

## 0.1.10 - 2026-12-21

- New Print and QSL page in Setup, for special events, the General log and the contests. Anyone can use it, no settings password needed. It works with no internet and makes PDFs to print:
  - **QSL labels** to stick on cards, on Avery 5160, 5161, 5162 or 5163 sheets (or any brand that matches them). Each station gets a label with the date, UTC time, band, mode, signal report and our call. Several contacts with one station share a label, and you can start partway down a used sheet.
  - **QSL card list**: who to send cards to, one line per station, with boxes to tick for sent and received. Mailing addresses are not in the log.
  - **Contact report**: every contact in order with its details.
  - Print everyone, only the calls you type, or a range of dates.
- New Ready check tab: one screen to look at before the event. For every station it shows whether it is on, has the newest version, is synced, is on the same event, has a settings password, and whether its radio and the public dashboard are connected. Below that is a list of what to fix, with a button to the right Setup page. It also says when the stations are set to a different contest than the one coming up, when a station that was here before is missing, and when a logger nearby has a different event key. Update every station first: older versions can't report everything.

## 0.1.9 - 2026-12-21

- The admin dashboard has a new Edits and deletes list: every contact that was changed or deleted at any station, when, by which operator and at which station, with the old and new values and who logged it first. Find by call, or show only deletes, one station or one operator. Changes made before this version are listed too, with the station but not the operator. Update every station so each one records who made its changes.

## 0.1.8 - 2026-12-21

- Fixed: the logger didn't finish closing when a radio was connected. Closing it while the voice keyer is talking also makes sure the radio stops transmitting first.
- Special events and everyday logging, not only Field Day. Setup › Event › New special event starts a separate log with its own name and callsign (a 1x1 call like W4T, say) and switches every station to it. There is also a General log for everyday contacts. Contest logs and the club's Field Day call are untouched: pick them again under Now logging.
- In those logs the entry line takes signal reports (59 or 599 already filled in), name, city, state or country, and notes. Only the callsign is required. There is no score and there are no dupes; typing a call you worked before shows their name, city and when.
- A States tab shows the states and provinces worked, and any countries. The 60, 30, 17 and 12 m bands can be picked there too, with their US limits in the band plan, including the 2026 rules for 60 m.
- F1–F8 have their own set of messages for these logs ("CQ, CQ, CQ, this is…"), so the Field Day messages stay as they are. WSJT-X contacts log with their reports and grid; no Field Day activity setting needed.
- ADIF export carries the reports, name, city, state and notes. The public dashboard shows a board for the special event (contacts, bands, operators, states, no score); names, cities and notes are never sent, and the General log is not sent at all.
- Update every station before starting a special event: a station on an older version would keep logging as Field Day.
- Club recap for the website: after the event, **Club recap for the website…** on the Score tab saves a folder with a Markdown post (`index.md`) and a sections map picture, laid out like the 2026 Field Day recap on w4trc.org. It has the totals, busiest hour, band breakdown, bonuses, sections and each operator's contacts, by callsign only. It works for special events too, with states instead of sections. It is marked as a draft, so nothing shows on the site until you add your story and remove `draft: true`.

## 0.1.7 - 2026-12-21

- The admin dashboard now lists every contact in the log, from all stations, newest first, with new ones appearing as they are logged. Find by call, section or operator, and filter by band, mode, station, operator or dupes only. It is read-only, like the rest of that page.
- A cleaner look, still high contrast for daylight: a blue-edged top bar with QSOs, score and rate in their own boxes, a bigger entry row with bolder labels, tabs that read like tabs, a log with a header row and striped lines, and tidier section boxes, score and rate panels. Night mode gets the same treatment.
- Setup is split into pages with a list on the left (Radio, Phone messages, WSJT-X, Event, Station, Operators, Messages, Network, Public dashboard, Stream Deck, Updates, Backups, Password) instead of one long scroll. The list shows which pages anyone can change and which need the settings password, with a lock on the locked ones and a ⚠ on anything not set up yet (club call, class or section, operators, event key, password).
- A bar at the top of Setup says whether settings are locked, unlocked (with a Lock now button) or have no password at all.
- The bonus checklist on the Score tab is now locked with the settings password like the rest of the event setup. Without it the boxes and proof notes are read-only, and the Score tab has its own Unlock box. Set a settings password, or anyone can still change them.

## 0.1.6 - 2026-12-20

- Synthesized voice for phone: F1–F8 can speak CQ, the exchange and the other messages with the computer's own voice instead of the radio's voice memories, so nobody has to record T1–T8. Calls are spelled phonetically (KE4ABC is "Kilo Echo Four Alpha Bravo Charlie") and the section is said by name. Works with no internet. Turn it on in Setup › Radio › Phone messages, pick the radio's sound device (USB Audio CODEC) and set the IC-7300's DATA OFF MOD to MIC,USB. The logger keys the radio while it talks and unkeys when done; Esc stops it.
- Each message has a new Spoken text, shared like the CW text. "Hear F1 on this computer" plays it on the speakers without transmitting.
- Enter sends messages now works in phone too when synthesized voice is on, and the Keyer tab has a box to say any text. Stream Deck: `/api/say?text=…`.
- The radio's voice memories T1–T8 still work as before and stay the default.
- New Operators tab: who is on which station right now (with band and mode, when their current run started and their QSOs there in the last hour), and every operator's QSOs and points from all stations, split by mode and band, with their last 60 minutes, best hour and last QSO. Click an operator for their own band and mode table.
- A warning when the same operator is signed in on two stations at once, so their QSOs don't land under the wrong station.
- The admin dashboard shows the same operator tables.
- Natural voices for the voice keyer: eleven lifelike voices (Ryan, Lessac, Joe, John, Amy, Alan and more) that sound like a person, not a robot. Each downloads once per station (about 67 MB) in Setup › Radio › Phone messages › Natural voices, then works with no internet. Download them at home before Field Day. The first one you download becomes the station's voice.

## 0.1.5 - 2026-12-20

- WSJT-X and JTDX: FT8 and FT4 contacts logged in WSJT-X go straight into this station's log, with the signed-in operator, dupe check and sync. Setup › Radio › WSJT-X: turn it on and set the UDP port (2237 by default). Put WSJT-X in ARRL Field Day mode so the class and section come along. In Winter Field Day they are still logged but marked not allowed.
- Band and mode can follow WSJT-X when no radio is connected to the logger.
- Fixed: the operator menu (click the OP call, or Ctrl+O) was cut off under the top bar, so you couldn't reach Add or pick a different operator.

## 0.1.4 - 2026-12-20

- Each release now lists what changed, and the app's update notice shows it ("What's new").
- After a partial call like `K4?` is sent in CW, the `?` is taken back out of the call box so you can keep typing the rest of the call.
- New `?` button to the left of the call box: click it to send what you have typed so far with a `?` (CW only).

## 0.1.3 - 2026-12-20

- Windows (installed copy): new versions download in the background and install when you click Restart and install, or when the logger closes. Never while operating.
- Setup › Updates: choose whether a downloaded update installs when the logger closes.

## 0.1.2 - 2026-12-20

- The app tells you when a newer version is on GitHub (checks quietly, only when the internet works). Download opens the release page; Later hides it until the next version.
- Setup › Updates: see this station's version, check now, or turn checks off.

## 0.1.1 - 2026-12-20

- IC-7300: the logger turns on the radio's break-in (BK-IN) before keying CW, so it transmits instead of only playing sidetone. Setup › Radio › Break-in: semi (default), full, or leave as set on the radio.
- Network admin page: a read-only web page with every station, the connection mesh, sync traffic and a security log.
- Radio settings no longer need the settings password.

## 0.1.0 - 2026-12-20

First release.

- ARRL Field Day and Winter Field Day (WFDA 2027 rules), each with its own log.
- 4–5 stations sync over wifi with no main station; logs catch up after a drop.
- Sections grid, offline ARRL section map, big needed-sections window.
- Call parking (`//`), dupe checking, band plan warnings, rate meter.
- IC-7300: F1–F8 CW messages and voice memories, Enter sends (CW), sending bar, Stream Deck buttons.
- Bonus/objective checklist with proof notes, printable submission summary.
- ADIF and Cabrillo export, public dashboard upload.
