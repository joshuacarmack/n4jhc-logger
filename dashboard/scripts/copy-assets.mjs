// Copies the shared section map and Leaflet into public/ so the Worker serves
// them itself: the page makes no third-party requests. Runs before dev and deploy.
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(root, 'public');
const copy = (from, to) => { mkdirSync(dirname(to), { recursive: true }); cpSync(from, to, { recursive: true }); };

copy(join(root, '..', 'assets', 'geo', 'sections.geojson'), join(out, 'geo', 'sections.geojson'));
copy(join(root, '..', 'assets', 'geo', 'mexico.geojson'), join(out, 'geo', 'mexico.geojson'));
copy(join(root, '..', 'assets', 'geo', 'LICENSE-world-atlas.txt'), join(out, 'geo', 'LICENSE-world-atlas.txt'));
copy(join(root, '..', 'assets', 'geo', 'LICENSE-us-atlas.txt'), join(out, 'geo', 'LICENSE-us-atlas.txt'));
copy(join(root, '..', 'assets', 'geo', 'LICENSE-click_that_hood.txt'), join(out, 'geo', 'LICENSE-click_that_hood.txt'));
const leaflet = join(root, 'node_modules', 'leaflet', 'dist');
for (const f of ['leaflet.js', 'leaflet.css']) copy(join(leaflet, f), join(out, 'vendor', 'leaflet', f));
copy(join(root, 'node_modules', 'leaflet', 'LICENSE'), join(out, 'vendor', 'leaflet', 'LICENSE'));
console.log('assets copied to public/');
