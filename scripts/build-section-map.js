'use strict';

// Builds assets/geo/sections.geojson: one feature per ARRL/RAC section, made
// by merging census county shapes for split states (src/core/section-counties.js)
// and using whole states and provinces elsewhere. Run: npm run build:map
// The output is shared with the dashboard so both draw the same map.

const fs = require('node:fs');
const path = require('node:path');
const topojson = require('topojson-client');
const counties = require('us-atlas/counties-10m.json');
const SPLIT = require('../src/core/section-counties');
const { SHAPE_SECTIONS, SECTIONS } = require('../src/core/sections');

const ROOT = path.join(__dirname, '..');
const canada = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/geo/canada.geojson'), 'utf8'));

const STATE_FIPS = { CA: '06', WA: '53', MA: '25', NJ: '34', NY: '36', PA: '42', FL: '12', TX: '48' };
const norm = (s) => s.toLowerCase().replace(/[.\s-]/g, '');
const nameOf = Object.fromEntries(SECTIONS.map((s) => [s.code, s.name]));

// Round to ~100 m and drop repeated points: plenty for a section map.
function shrink(geom) {
  const r = (c) => [Math.round(c[0] * 1000) / 1000, Math.round(c[1] * 1000) / 1000];
  const ring = (pts) => {
    const out = [];
    for (const p of pts.map(r)) if (!out.length || out.at(-1)[0] !== p[0] || out.at(-1)[1] !== p[1]) out.push(p);
    return out;
  };
  if (geom.type === 'Polygon') return { type: 'Polygon', coordinates: geom.coordinates.map(ring).filter((x) => x.length >= 4) };
  if (geom.type === 'MultiPolygon') return { type: 'MultiPolygon', coordinates: geom.coordinates.map((p) => p.map(ring).filter((x) => x.length >= 4)).filter((p) => p.length) };
  return geom;
}

const features = [];
const add = (code, geometry, region) => features.push({ type: 'Feature', properties: { code, name: nameOf[code] || code, region }, geometry: shrink(geometry) });

// Split states: merge their counties per section.
const countyGeoms = counties.objects.counties.geometries;
const splitStateNames = new Set();
for (const [st, secs] of Object.entries(SPLIT)) {
  const fips = STATE_FIPS[st];
  const inState = countyGeoms.filter((g) => g.id.startsWith(fips));
  for (const [code, list] of Object.entries(secs)) {
    const want = new Set(list.map(norm));
    const geoms = inState.filter((g) => want.has(norm(g.properties.name)));
    if (geoms.length !== list.length) throw new Error(`${code}: found ${geoms.length} of ${list.length} counties`);
    add(code, topojson.merge(counties, geoms), st);
  }
}
for (const [st, fips] of Object.entries(STATE_FIPS)) {
  const g = counties.objects.states.geometries.find((x) => x.id === fips);
  splitStateNames.add(g.properties.name);
}

// Every other state: one section each (Maryland and DC together make MDC).
const states = counties.objects.states.geometries;
const byCode = {};
for (const g of states) {
  const name = g.properties.name;
  if (splitStateNames.has(name)) continue;
  const secs = SHAPE_SECTIONS[name];
  if (!secs || secs.length !== 1) continue;
  (byCode[secs[0]] = byCode[secs[0]] || []).push(g);
}
for (const [code, geoms] of Object.entries(byCode)) add(code, topojson.merge(counties, geoms), 'US');

// Canada: provinces. Ontario's four sections (GH, ONE, ONN, ONS) share one
// shape until census division borders are added; the territories make TER.
const caByCode = {};
for (const f of canada.features) {
  const secs = SHAPE_SECTIONS[f.properties.name];
  if (!secs) continue;
  const code = secs.length === 1 ? secs[0] : 'ON';
  (caByCode[code] = caByCode[code] || []).push(f.geometry);
}
for (const [code, geoms] of Object.entries(caByCode)) {
  const coords = geoms.flatMap((g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates));
  const f = { type: 'MultiPolygon', coordinates: coords };
  if (code === 'ON') features.push({ type: 'Feature', properties: { code: 'ON', name: 'Ontario', region: 'CA', sections: ['GH', 'ONE', 'ONN', 'ONS'] }, geometry: shrink(f) });
  else add(code, f, 'CA');
}

const out = { type: 'FeatureCollection', note: 'ARRL/RAC sections. Counties: ARRL Section Boundaries (arrl.org/section-boundaries). Shapes: us-atlas (US Census, ISC), click_that_hood (MIT).', features };
const file = path.join(ROOT, 'assets/geo/sections.geojson');
fs.writeFileSync(file, JSON.stringify(out));
const codes = new Set(features.flatMap((f) => f.properties.sections || [f.properties.code]));
const missing = SECTIONS.map((s) => s.code).filter((c) => !codes.has(c));
console.log(`wrote ${features.length} features, ${(fs.statSync(file).size / 1024).toFixed(0)} KB; sections without a shape: ${missing.join(' ') || 'none'}`);
