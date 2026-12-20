'use strict';

// ARRL and RAC sections, grouped by division as on the ARRL section list.
const DIVISIONS = [
  { name: 'Atlantic', sections: [['DE', 'Delaware'], ['EPA', 'Eastern Pennsylvania'], ['MDC', 'Maryland-DC'], ['NNY', 'Northern New York'], ['SNJ', 'Southern New Jersey'], ['WNY', 'Western New York'], ['WPA', 'Western Pennsylvania']] },
  { name: 'Central', sections: [['IL', 'Illinois'], ['IN', 'Indiana'], ['WI', 'Wisconsin']] },
  { name: 'Dakota', sections: [['MN', 'Minnesota'], ['ND', 'North Dakota'], ['SD', 'South Dakota']] },
  { name: 'Delta', sections: [['AR', 'Arkansas'], ['LA', 'Louisiana'], ['MS', 'Mississippi'], ['TN', 'Tennessee']] },
  { name: 'Great Lakes', sections: [['KY', 'Kentucky'], ['MI', 'Michigan'], ['OH', 'Ohio']] },
  { name: 'Hudson', sections: [['ENY', 'Eastern New York'], ['NLI', 'New York City-Long Island'], ['NNJ', 'Northern New Jersey']] },
  { name: 'Midwest', sections: [['IA', 'Iowa'], ['KS', 'Kansas'], ['MO', 'Missouri'], ['NE', 'Nebraska']] },
  { name: 'New England', sections: [['CT', 'Connecticut'], ['EMA', 'Eastern Massachusetts'], ['ME', 'Maine'], ['NH', 'New Hampshire'], ['RI', 'Rhode Island'], ['VT', 'Vermont'], ['WMA', 'Western Massachusetts']] },
  { name: 'Northwestern', sections: [['AK', 'Alaska'], ['EWA', 'Eastern Washington'], ['ID', 'Idaho'], ['MT', 'Montana'], ['OR', 'Oregon'], ['WWA', 'Western Washington']] },
  { name: 'Pacific', sections: [['EB', 'East Bay'], ['NV', 'Nevada'], ['PAC', 'Pacific'], ['SCV', 'Santa Clara Valley'], ['SF', 'San Francisco'], ['SJV', 'San Joaquin Valley'], ['SV', 'Sacramento Valley']] },
  { name: 'Roanoke', sections: [['NC', 'North Carolina'], ['SC', 'South Carolina'], ['VA', 'Virginia'], ['WV', 'West Virginia']] },
  { name: 'Rocky Mountain', sections: [['CO', 'Colorado'], ['NM', 'New Mexico'], ['UT', 'Utah'], ['WY', 'Wyoming']] },
  { name: 'Southeastern', sections: [['AL', 'Alabama'], ['GA', 'Georgia'], ['NFL', 'Northern Florida'], ['PR', 'Puerto Rico'], ['SFL', 'Southern Florida'], ['VI', 'US Virgin Islands'], ['WCF', 'West Central Florida']] },
  { name: 'Southwestern', sections: [['AZ', 'Arizona'], ['LAX', 'Los Angeles'], ['ORG', 'Orange'], ['SB', 'Santa Barbara'], ['SDG', 'San Diego']] },
  { name: 'West Gulf', sections: [['NTX', 'North Texas'], ['OK', 'Oklahoma'], ['STX', 'South Texas'], ['WTX', 'West Texas']] },
  { name: 'Canada', sections: [['AB', 'Alberta'], ['BC', 'British Columbia'], ['GH', 'Golden Horseshoe'], ['MB', 'Manitoba'], ['NB', 'New Brunswick'], ['NL', 'Newfoundland and Labrador'], ['NS', 'Nova Scotia'], ['ONE', 'Ontario East'], ['ONN', 'Ontario North'], ['ONS', 'Ontario South'], ['PE', 'Prince Edward Island'], ['QC', 'Quebec'], ['SK', 'Saskatchewan'], ['TER', 'Territories']] },
];

const SECTIONS = DIVISIONS.flatMap((d) => d.sections.map(([code, name]) => ({ code, name, division: d.name })));
const CODES = new Set(SECTIONS.map((s) => s.code));
const DX = 'DX';

// Map shapes are states and provinces; this says which sections each one holds.
// A shape is partly lit when only some of its sections are worked.
const SHAPE_SECTIONS = {
  Alabama: ['AL'], Alaska: ['AK'], Arizona: ['AZ'], Arkansas: ['AR'],
  California: ['EB', 'LAX', 'ORG', 'SB', 'SCV', 'SDG', 'SF', 'SJV', 'SV'],
  Colorado: ['CO'], Connecticut: ['CT'], Delaware: ['DE'], 'District of Columbia': ['MDC'],
  Florida: ['NFL', 'SFL', 'WCF'], Georgia: ['GA'], Hawaii: ['PAC'], Idaho: ['ID'], Illinois: ['IL'],
  Indiana: ['IN'], Iowa: ['IA'], Kansas: ['KS'], Kentucky: ['KY'], Louisiana: ['LA'], Maine: ['ME'],
  Maryland: ['MDC'], Massachusetts: ['EMA', 'WMA'], Michigan: ['MI'], Minnesota: ['MN'],
  Mississippi: ['MS'], Missouri: ['MO'], Montana: ['MT'], Nebraska: ['NE'], Nevada: ['NV'],
  'New Hampshire': ['NH'], 'New Jersey': ['NNJ', 'SNJ'], 'New Mexico': ['NM'],
  'New York': ['ENY', 'NLI', 'NNY', 'WNY'], 'North Carolina': ['NC'], 'North Dakota': ['ND'],
  Ohio: ['OH'], Oklahoma: ['OK'], Oregon: ['OR'], Pennsylvania: ['EPA', 'WPA'],
  'Puerto Rico': ['PR'], 'Rhode Island': ['RI'], 'South Carolina': ['SC'], 'South Dakota': ['SD'],
  Tennessee: ['TN'], Texas: ['NTX', 'STX', 'WTX'], 'United States Virgin Islands': ['VI'],
  Utah: ['UT'], Vermont: ['VT'], Virginia: ['VA'], Washington: ['EWA', 'WWA'],
  'West Virginia': ['WV'], Wisconsin: ['WI'], Wyoming: ['WY'],
  // Canada (province names as in canada.geojson)
  Alberta: ['AB'], 'British Columbia': ['BC'], Manitoba: ['MB'], 'New Brunswick': ['NB'],
  'Newfoundland and Labrador': ['NL'], 'Nova Scotia': ['NS'], Ontario: ['GH', 'ONE', 'ONN', 'ONS'],
  'Prince Edward Island': ['PE'], Quebec: ['QC'], Saskatchewan: ['SK'],
  'Northwest Territories': ['TER'], 'Yukon Territory': ['TER'], Yukon: ['TER'], Nunavut: ['TER'],
};

function isSection(code) {
  return CODES.has(code) || code === DX;
}

// Turn what the operator typed into a section code: accepts the code or the
// full name, any case. Returns null when nothing matches exactly.
function resolveSection(text) {
  const t = String(text || '').trim().toUpperCase();
  if (!t) return null;
  if (isSection(t)) return t;
  const hit = SECTIONS.find((s) => s.name.toUpperCase() === t);
  return hit ? hit.code : null;
}

// Suggestions for a partly typed section, codes first, then names.
function suggestSections(text, limit = 6) {
  const t = String(text || '').trim().toUpperCase();
  if (!t) return [];
  const byCode = SECTIONS.filter((s) => s.code.startsWith(t));
  const byName = SECTIONS.filter((s) => !s.code.startsWith(t) && s.name.toUpperCase().includes(t));
  return [...byCode, ...byName].slice(0, limit);
}

module.exports = { DIVISIONS, SECTIONS, SHAPE_SECTIONS, DX, isSection, resolveSection, suggestSections };
