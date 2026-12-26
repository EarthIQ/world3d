// Fetch the valley's human layer from OpenStreetMap (Overpass API) and bake
// it to public/data/osm.json: road centerlines (for draped asphalt ribbons and
// car paths) and building footprints (Yosemite Village, Curry Village, the
// Ahwahnee...). Tunnel segments are dropped — the Wawona Road tunnel must not
// drape over the mountain above Tunnel View.
//
// Ways that belong to the same named road are chained into long polylines so
// cars can drive the full length of Northside/Southside Drive.
import { writeFileSync, mkdirSync } from 'node:fs';
import { roadQuery, roadFromTags, chainWays } from '../../src/data/roads.js';

const ROAD_BBOX = [37.66, -119.78, 37.79, -119.48];   // s, w, n, e — full map
const BLDG_BBOX = [37.70, -119.68, 37.77, -119.52];   // valley core only

const query = `
[out:json][timeout:120];
(
  ${roadQuery(ROAD_BBOX.join(','))}
  way["building"](${BLDG_BBOX.join(',')});
  way["waterway"~"^(river|stream)$"](${ROAD_BBOX.join(',')});
);
out geom tags;
`;

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

let data = null;
for (const url of ENDPOINTS) {
  try {
    console.log(`querying ${url} ...`);
    const res = await fetch(url, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(query),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'yosemite-3d/0.2 (open-source Three.js demo; github.com/shloked)',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = await res.json();
    break;
  } catch (err) {
    console.warn(`  failed: ${err.message}`);
  }
}
if (!data) {
  console.error('all Overpass endpoints failed');
  process.exit(1);
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const rawRoads = [];
const rawWaterways = [];
const buildings = [];

for (const el of data.elements) {
  if (el.type !== 'way' || !el.geometry) continue;
  const tags = el.tags ?? {};
  const pts = el.geometry.map((g) => [r6(g.lon), r6(g.lat)]);
  if (tags.building) {
    if (pts.length < 4) continue;
    const levels = Number(tags['building:levels']) || 0;
    buildings.push({ pts, levels, kind: tags.building });
  } else if (tags.highway) {
    if (tags.tunnel || tags.covered === 'yes') continue;
    if (pts.length < 2) continue;
    rawRoads.push(roadFromTags(tags, pts));
  } else if (tags.waterway) {
    if (pts.length < 2) continue;
    rawWaterways.push({ name: tags.name || '', type: tags.waterway, pts });
  }
}

const roads = chainWays(rawRoads);
const waterways = chainWays(rawWaterways, ['name', 'type']);

const km = roads.reduce((s, r) => {
  for (let i = 1; i < r.pts.length; i++) {
    const dx = (r.pts[i][0] - r.pts[i - 1][0]) * 88e3; // ~m per deg lon at 37.7°
    const dy = (r.pts[i][1] - r.pts[i - 1][1]) * 111e3;
    s += Math.hypot(dx, dy) / 1000;
  }
  return s;
}, 0);

mkdirSync('public/data', { recursive: true });
const out = { roads, buildings, waterways };
writeFileSync('public/data/osm.json', JSON.stringify(out));
console.log(`roads: ${roads.length} chains (${km.toFixed(0)} km), buildings: ${buildings.length}, waterways: ${waterways.length}`);
console.log(`wrote public/data/osm.json (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`);
