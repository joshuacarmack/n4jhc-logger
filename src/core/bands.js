'use strict';

// The bands. general marks those that are only for general logging: contests
// don't use 60, 30, 17 and 12 m. edgeKhz is used when no frequency is known; cabrillo is the
// Cabrillo 3.0 frequency field for that band (kHz on HF, band designator on VHF+).
const BANDS = [
  { id: '160m', edgeKhz: 1800, cabrillo: '1800', adif: '160m' },
  { id: '80m', edgeKhz: 3500, cabrillo: '3500', adif: '80m' },
  { id: '60m', edgeKhz: 5330.5, cabrillo: '5330', adif: '60m', general: true },
  { id: '40m', edgeKhz: 7000, cabrillo: '7000', adif: '40m' },
  { id: '30m', edgeKhz: 10100, cabrillo: '10100', adif: '30m', general: true },
  { id: '20m', edgeKhz: 14000, cabrillo: '14000', adif: '20m' },
  { id: '17m', edgeKhz: 18068, cabrillo: '18068', adif: '17m', general: true },
  { id: '15m', edgeKhz: 21000, cabrillo: '21000', adif: '15m' },
  { id: '12m', edgeKhz: 24890, cabrillo: '24890', adif: '12m', general: true },
  { id: '10m', edgeKhz: 28000, cabrillo: '28000', adif: '10m' },
  { id: '6m', edgeKhz: 50000, cabrillo: '50', adif: '6m' },
  { id: '2m', edgeKhz: 144000, cabrillo: '144', adif: '2m' },
  { id: '1.25m', edgeKhz: 222000, cabrillo: '222', adif: '1.25m' },
  { id: '70cm', edgeKhz: 420000, cabrillo: '432', adif: '70cm' },
  { id: '33cm', edgeKhz: 902000, cabrillo: '902', adif: '33cm' },
  { id: '23cm', edgeKhz: 1240000, cabrillo: '1.2G', adif: '23cm' },
];

const BAND_IDS = BANDS.map((b) => b.id);

// The bands an event may use: all of them for general logging.
function bandsFor(general = false) {
  return BANDS.filter((b) => general || !b.general);
}
const byId = new Map(BANDS.map((b) => [b.id, b]));

function getBand(id) {
  return byId.get(id) || null;
}

// Specific modes the operator can pick, and the Field Day mode group each falls in.
// Dupes and points go by group: all voice is PH, all non-CW digital is DG.
const MODES = [
  { id: 'SSB', group: 'PH', adif: { mode: 'SSB' } },
  { id: 'FM', group: 'PH', adif: { mode: 'FM' } },
  { id: 'AM', group: 'PH', adif: { mode: 'AM' } },
  { id: 'CW', group: 'CW', adif: { mode: 'CW' } },
  { id: 'FT8', group: 'DG', adif: { mode: 'FT8' } },
  { id: 'FT4', group: 'DG', adif: { mode: 'MFSK', submode: 'FT4' } },
  { id: 'RTTY', group: 'DG', adif: { mode: 'RTTY' } },
  { id: 'PSK31', group: 'DG', adif: { mode: 'PSK', submode: 'PSK31' } },
  { id: 'PSK63', group: 'DG', adif: { mode: 'PSK', submode: 'PSK63' } },
  { id: 'JS8', group: 'DG', adif: { mode: 'MFSK', submode: 'JS8' } },
  { id: 'OLIVIA', group: 'DG', adif: { mode: 'OLIVIA' } },
  { id: 'MFSK', group: 'DG', adif: { mode: 'MFSK' } },
  { id: 'CONTESTIA', group: 'DG', adif: { mode: 'CONTESTI' } },
  { id: 'THOR', group: 'DG', adif: { mode: 'THOR' } },
];

const MODE_IDS = MODES.map((m) => m.id);
const modeById = new Map(MODES.map((m) => [m.id, m]));
const MODE_GROUPS = ['PH', 'CW', 'DG'];

function getMode(id) {
  return modeById.get(id) || null;
}

function modeGroup(modeId) {
  const m = getMode(modeId);
  return m ? m.group : null;
}

module.exports = { BANDS, BAND_IDS, bandsFor, getBand, MODES, MODE_IDS, MODE_GROUPS, getMode, modeGroup };
