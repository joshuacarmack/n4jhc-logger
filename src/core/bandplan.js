'use strict';

const { getBand } = require('./bands');

// US amateur privileges (FCC Part 97.301 and 97.305),
// in kHz. Each segment says which modes are allowed and which license classes
// may transmit there. E = Extra, A = Advanced, G = General, T = Technician.
// Novice privileges are left out; nobody at Field Day holds one any more.
//
// Under 97.105 a lower-class operator may use a higher-class control operator's
// privileges while that person is present, so the logger warns and never blocks.

const CW_DATA = 'CW/Data';
const PHONE = 'Phone';
const ALL = 'All modes';
const CW_ONLY = 'CW only';
const CH_60 = 'Channel, 100 W ERP';
const SEG_60 = 'All modes, 9.15 W ERP';

const BAND_PLAN = {
  '160m': [
    { lo: 1800, hi: 2000, use: ALL, classes: 'EAG' },
  ],
  '80m': [
    { lo: 3500, hi: 3525, use: CW_DATA, classes: 'E' },
    { lo: 3525, hi: 3600, use: CW_DATA, classes: 'EAG', cwOnly: 'T' },
    { lo: 3600, hi: 3700, use: PHONE, classes: 'E' },
    { lo: 3700, hi: 3800, use: PHONE, classes: 'EA' },
    { lo: 3800, hi: 4000, use: PHONE, classes: 'EAG' },
  ],
  // 60 m rules in force since 2026-02-13: four channels at 100 W ERP and a
  // segment at 9.15 W ERP, 2.8 kHz wide at most. Channels run from the USB dial
  // frequency to the top of the signal.
  // https://www.arrl.org/news/new-60-meter-frequencies-available-as-of-february-13
  '60m': [
    { lo: 5330.5, hi: 5333.4, use: CH_60, classes: 'EAG' },
    { lo: 5346.5, hi: 5349.4, use: CH_60, classes: 'EAG' },
    { lo: 5351.5, hi: 5366.5, use: SEG_60, classes: 'EAG' },
    { lo: 5371.5, hi: 5374.4, use: CH_60, classes: 'EAG' },
    { lo: 5403.5, hi: 5406.4, use: CH_60, classes: 'EAG' },
  ],
  '40m': [
    { lo: 7000, hi: 7025, use: CW_DATA, classes: 'E' },
    { lo: 7025, hi: 7125, use: CW_DATA, classes: 'EAG', cwOnly: 'T' },
    { lo: 7125, hi: 7175, use: PHONE, classes: 'EA' },
    { lo: 7175, hi: 7300, use: PHONE, classes: 'EAG' },
  ],
  '30m': [
    { lo: 10100, hi: 10150, use: CW_DATA, classes: 'EAG' },
  ],
  '20m': [
    { lo: 14000, hi: 14025, use: CW_DATA, classes: 'E' },
    { lo: 14025, hi: 14150, use: CW_DATA, classes: 'EAG' },
    { lo: 14150, hi: 14175, use: PHONE, classes: 'E' },
    { lo: 14175, hi: 14225, use: PHONE, classes: 'EA' },
    { lo: 14225, hi: 14350, use: PHONE, classes: 'EAG' },
  ],
  '17m': [
    { lo: 18068, hi: 18110, use: CW_DATA, classes: 'EAG' },
    { lo: 18110, hi: 18168, use: PHONE, classes: 'EAG' },
  ],
  '15m': [
    { lo: 21000, hi: 21025, use: CW_DATA, classes: 'E' },
    { lo: 21025, hi: 21200, use: CW_DATA, classes: 'EAG', cwOnly: 'T' },
    { lo: 21200, hi: 21225, use: PHONE, classes: 'E' },
    { lo: 21225, hi: 21275, use: PHONE, classes: 'EA' },
    { lo: 21275, hi: 21450, use: PHONE, classes: 'EAG' },
  ],
  '12m': [
    { lo: 24890, hi: 24930, use: CW_DATA, classes: 'EAG' },
    { lo: 24930, hi: 24990, use: PHONE, classes: 'EAG' },
  ],
  '10m': [
    { lo: 28000, hi: 28300, use: CW_DATA, classes: 'EAGT' },
    { lo: 28300, hi: 28500, use: PHONE, classes: 'EAGT' },
    { lo: 28500, hi: 29700, use: PHONE, classes: 'EAG' },
  ],
  '6m': [
    { lo: 50000, hi: 50100, use: CW_ONLY, classes: 'EAGT' },
    { lo: 50100, hi: 54000, use: ALL, classes: 'EAGT' },
  ],
  '2m': [
    { lo: 144000, hi: 144100, use: CW_ONLY, classes: 'EAGT' },
    { lo: 144100, hi: 148000, use: ALL, classes: 'EAGT' },
  ],
  '1.25m': [
    { lo: 222000, hi: 225000, use: ALL, classes: 'EAGT' },
  ],
  '70cm': [
    { lo: 420000, hi: 450000, use: ALL, classes: 'EAGT' },
  ],
  '33cm': [
    { lo: 902000, hi: 928000, use: ALL, classes: 'EAGT' },
  ],
  '23cm': [
    { lo: 1240000, hi: 1300000, use: ALL, classes: 'EAGT' },
  ],
};

// Common watering holes, as dial frequencies in kHz.
const COMMON = {
  '160m': [{ khz: 1840, label: 'FT8' }],
  '80m': [{ khz: 3573, label: 'FT8' }, { khz: 3575, label: 'FT4' }, { khz: 3580, label: 'RTTY/PSK' }],
  '60m': [{ khz: 5357, label: 'FT8' }],
  '40m': [{ khz: 7047.5, label: 'FT4' }, { khz: 7074, label: 'FT8' }, { khz: 7080, label: 'RTTY/PSK' }],
  '30m': [{ khz: 10136, label: 'FT8' }, { khz: 10140, label: 'FT4' }],
  '20m': [{ khz: 14070, label: 'PSK31' }, { khz: 14074, label: 'FT8' }, { khz: 14080, label: 'FT4' }],
  '17m': [{ khz: 18100, label: 'FT8' }, { khz: 18104, label: 'FT4' }],
  '15m': [{ khz: 21074, label: 'FT8' }, { khz: 21140, label: 'FT4' }],
  '12m': [{ khz: 24915, label: 'FT8' }, { khz: 24919, label: 'FT4' }],
  '10m': [{ khz: 28074, label: 'FT8' }, { khz: 28180, label: 'FT4' }],
  '6m': [{ khz: 50125, label: 'SSB calling' }, { khz: 50313, label: 'FT8' }, { khz: 50318, label: 'FT4' }],
  '2m': [{ khz: 144174, label: 'FT8' }, { khz: 144200, label: 'SSB calling' }, { khz: 146520, label: 'FM simplex calling' }],
  '1.25m': [{ khz: 223500, label: 'FM simplex calling' }],
  '70cm': [{ khz: 432100, label: 'SSB calling' }, { khz: 446000, label: 'FM simplex calling' }],
};

const LICENSE_NAMES = { E: 'Extra', A: 'Advanced', G: 'General', T: 'Technician' };

// general: also look on the bands contests don't use (60, 30, 17 and 12 m).
function bandForFreq(khz, { general = false } = {}) {
  for (const [band, segs] of Object.entries(BAND_PLAN)) {
    if (!general && getBand(band).general) continue;
    if (khz >= segs[0].lo && khz <= segs[segs.length - 1].hi) return band;
  }
  return null;
}

function segmentAt(band, khz) {
  const segs = BAND_PLAN[band] || [];
  // Band edges belong to the segment that starts there, except the top edge.
  return segs.find((s) => khz >= s.lo && khz < s.hi) || (segs.length && khz === segs[segs.length - 1].hi ? segs[segs.length - 1] : null);
}

// Check a frequency against the band, the mode group and the operator's license.
// Returns { band, segment, problems: [{ level: 'error'|'warn', text }] }.
function checkFrequency(khz, { band, modeGroup, license, general = false } = {}) {
  const problems = [];
  const f = Number(khz);
  if (!Number.isFinite(f) || f <= 0) return { band: null, segment: null, problems };
  const fBand = bandForFreq(f, { general });
  if (!fBand) {
    problems.push({ level: 'error', text: `${f} kHz is not in ${general ? 'an amateur' : 'a Field Day'} band` });
    return { band: null, segment: null, problems };
  }
  if (band && fBand !== band) problems.push({ level: 'warn', text: `${f} kHz is in ${fBand}, not ${band}` });
  const seg = segmentAt(fBand, f);
  if (!seg) problems.push({ level: 'warn', text: `${f} kHz is between the US ${fBand} channels` });
  if (seg && modeGroup) {
    if (modeGroup === 'PH' && (seg.use === CW_DATA || seg.use === CW_ONLY)) problems.push({ level: 'warn', text: `${f} kHz is in the ${seg.use} segment, not phone` });
    if (modeGroup === 'DG' && (seg.use === PHONE || seg.use === CW_ONLY)) problems.push({ level: 'warn', text: `${f} kHz is in the ${seg.use} segment, not data` });
    // CW is allowed in every segment, so it never warns here.
  }
  if (seg && license) {
    const ok = seg.classes.includes(license) || (seg.cwOnly && seg.cwOnly.includes(license) && modeGroup === 'CW');
    if (!ok) problems.push({ level: 'warn', text: `${LICENSE_NAMES[license] || license} privileges don't include ${f} kHz${modeGroup ? ` ${modeGroup}` : ''}: needs a control operator with them present` });
  }
  return { band: fBand, segment: seg, problems };
}

module.exports = { BAND_PLAN, COMMON, LICENSE_NAMES, bandForFreq, segmentAt, checkFrequency };
