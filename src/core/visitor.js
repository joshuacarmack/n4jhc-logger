'use strict';

// What the visitor screen shows, in words for people who don't know ham radio:
// "Voice" rather than SSB, "Eastern Pennsylvania" rather than EPA. Names, cities
// and notes from general and special event logs are left out.

const { rulesFor, isGeneral } = require('./rules');
const { SECTIONS, SHAPE_SECTIONS, DX } = require('./sections');
const { STATE_GROUPS } = require('./states');
const { modeGroup } = require('./bands');
const { isPota } = require('./parks');

const HOW = { PH: 'Voice', CW: 'Morse', DG: 'Digital' };
const LATEST = 14;
const sectionNames = new Map([...SECTIONS.map((s) => [s.code, s.name]), [DX, 'Outside the US and Canada'], ['MX', 'Mexico']]);
const stateNames = new Map(STATE_GROUPS.flatMap((g) => g.states));

const ABOUT = {
  'ARRL-FD': 'Ham radio clubs across the US and Canada are on the air this weekend, reaching as many other stations as they can.',
  WFD: 'Ham radio operators are on the air this weekend, practicing for emergencies in winter conditions.',
  GENERAL: 'These are live two-way radio contacts.',
  pota: 'This is Parks on the Air: we set up a radio station in a park and see how many people we can reach.',
};

// stats: buildStats() with opts.self, so it says who is on the air.
// recent: store.recent(), newest first. peers: the sync peer list.
function buildVisitor({ event, stats, recent = [], peers = [] }) {
  const general = isGeneral(event);
  const rules = rulesFor(event);
  const sc = stats.score;

  // Special events log states; the map is drawn in sections, so light all of a state's.
  const states = Object.keys(stats.states).filter((s) => stateNames.has(s));
  const sectionsOf = (state) => SHAPE_SECTIONS[stateNames.get(state)] || [];
  const worked = general ? [...new Set(states.flatMap(sectionsOf))] : stats.sectionsWorked.filter((s) => SECTIONS.some((x) => x.code === s));

  const contacts = { label: 'Contacts', value: sc.qsos + (sc.gotaQsos || 0) };
  const lastHour = { label: 'Last hour', value: stats.rate.last60 };
  return {
    call: event.call || '',
    eventName: general ? event.name : `${rules.name} ${event.year}`,
    about: isPota(event) ? ABOUT.pota : ABOUT[rules.contest],
    tiles: [contacts, general ? { label: 'States and provinces', value: states.length } : { label: 'Score', value: sc.total }, lastHour],
    worked,
    mapCaption: general ? `${states.length} of ${stateNames.size} states and provinces reached` : `${worked.length} of ${SECTIONS.length} radio sections reached`,
    buckets: stats.rate.buckets,
    latest: recent.filter((q) => !q.dupe).slice(0, LATEST).map((q) => ({
      id: q.id, at: q.ts_epoch, call: q.call, band: q.band, how: HOW[q.mode_group] || q.mode,
      place: general ? stateNames.get(q.state) || q.state || '' : sectionNames.get(q.section) || q.section,
      sections: general ? sectionsOf(q.state) : [q.section],
    })),
    onAir: (stats.onAir ? stats.onAir.stations : []).filter((s) => s.online && s.operator)
      .map((s) => ({ operator: s.operator, band: s.band, how: HOW[modeGroup(s.mode)] || s.mode })),
    // This computer has synced with other stations but can't hear any of them now.
    cutOff: peers.some((p) => p.lastSeen) && !peers.some((p) => p.online),
  };
}

module.exports = { buildVisitor };
