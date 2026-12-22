'use strict';

// The section map as plain SVG, so it needs no tiles or internet: a still picture
// for the web recap, and the shapes for the visitor screen to colour in itself.

const W = 1000;
const H = 640;
const RAD = Math.PI / 180;

// Albers equal-area conic, the usual projection for US maps.
function albers(lat1, lat2, lat0, lon0) {
  const n = (Math.sin(lat1 * RAD) + Math.sin(lat2 * RAD)) / 2;
  const c = Math.cos(lat1 * RAD) ** 2 + 2 * n * Math.sin(lat1 * RAD);
  const rho = (lat) => Math.sqrt(c - 2 * n * Math.sin(lat * RAD)) / n;
  const r0 = rho(lat0);
  return ([lon, lat]) => {
    const t = n * (lon - lon0) * RAD;
    return [rho(lat) * Math.sin(t), -(r0 - rho(lat) * Math.cos(t))];
  };
}

const MAIN = { project: albers(29.5, 45.5, 40, -95), scale: 1130, x: 480, y: 340 };
// Sections far from the rest get their own box along the bottom. keep drops
// islands that would not fit (Guam, for one).
const INSETS = [
  { codes: ['AK'], label: 'Alaska', box: [10, 500, 170, 130], project: albers(55, 65, 63, -154), scale: 230, x: 100, y: 563 },
  { codes: ['PAC'], label: 'Hawaii', box: [190, 540, 130, 90], project: albers(8, 18, 20.6, -157.4), scale: 900, x: 255, y: 588, keep: ([lon, lat]) => lon > -161 && lon < -154 && lat > 18 },
  { codes: ['PR', 'VI'], label: 'Puerto Rico and USVI', box: [820, 555, 170, 75], project: albers(8, 18, 18.2, -66), scale: 1900, x: 905, y: 600 },
];

function path(geometry, view) {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let d = '';
  for (const rings of polygons) {
    if (view.keep && !view.keep(rings[0][0])) continue;
    for (const ring of rings) {
      const pts = [];
      for (const [lon, lat] of ring) {
        // The Aleutians cross the date line.
        const [px, py] = view.project([lon > 0 ? lon - 360 : lon, lat]);
        const x = view.x + px * view.scale;
        const y = view.y + py * view.scale;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(x - last[0], y - last[1]) >= 0.8) pts.push([x, y]);
      }
      if (pts.length >= 3) d += `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
    }
  }
  return d;
}

// Every shape as { sections, d }, d being its SVG path. Ontario is one shape
// holding four sections; every other shape is one section.
// geo: assets/geo/sections.geojson, parsed.
function sectionMapShapes(geo) {
  const shapes = (features, view) => features
    .map((f) => ({ sections: f.properties.sections || [f.properties.code], d: path(f.geometry, view) }))
    .filter((s) => s.d);
  const inInset = new Set(INSETS.flatMap((i) => i.codes));
  return {
    main: shapes(geo.features.filter((f) => !inInset.has(f.properties.code)), MAIN),
    insets: INSETS.map((i) => ({ label: i.label, box: i.box, shapes: shapes(geo.features.filter((f) => i.codes.includes(f.properties.code)), i) })),
  };
}

// worked: section codes.
function sectionMapSvg(geo, worked) {
  const done = new Set(worked);
  const map = sectionMapShapes(geo);
  const draw = (shapes) => shapes.map((s) => `<path class="${s.sections.some((c) => done.has(c)) ? 'w' : 'n'}" d="${s.d}"/>`).join('');
  const insets = map.insets.map((i) => `<rect class="box" x="${i.box[0]}" y="${i.box[1]}" width="${i.box[2]}" height="${i.box[3]}" rx="4"/>`
    + draw(i.shapes)
    + `<text x="${i.box[0] + 6}" y="${i.box[1] + 14}">${i.label}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
<style>.w{fill:#1d5fa8}.n{fill:#d5d9de}.w,.n{stroke:#fff;stroke-width:.8;stroke-linejoin:round}.box{fill:#fff;stroke:#9aa3ad}text{font:12px system-ui,sans-serif;fill:#222}</style>
<rect width="${W}" height="${H}" fill="#fff"/>
${draw(map.main)}
${insets}
<rect class="w" x="490" y="608" width="16" height="16"/><text x="512" y="621">Worked</text>
<rect class="n" x="572" y="608" width="16" height="16"/><text x="594" y="621">Not worked</text>
</svg>
`;
}

module.exports = { sectionMapSvg, sectionMapShapes };
