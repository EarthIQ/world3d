import * as THREE from 'three';
import { readJSON, writeJSON } from '../shared/settings.js';

// Places you can jump to: curated viewpoints for Yosemite, OpenStreetMap
// peaks/towns/viewpoints for custom scenes (plus landmarks derived from the
// elevation data, so every scene has some), and the user's own saved views.

// view: [lon, lat, meters above ground] to look at the place from
const YOSEMITE = [
  { name: 'Tunnel View', kind: 'viewpoint', lon: -119.67738, lat: 37.71562, view: [-119.67738, 37.71562, 120], look: [-119.5332, 37.746, 2500] },
  { name: 'Half Dome', kind: 'peak', lon: -119.5332, lat: 37.746, view: [-119.5555, 37.7415, 700] },
  { name: 'El Capitan', kind: 'peak', lon: -119.6377, lat: 37.7339, view: [-119.6345, 37.7205, 250] },
  { name: 'Glacier Point', kind: 'viewpoint', lon: -119.5734, lat: 37.7281, view: [-119.5734, 37.7281, 30], look: [-119.5332, 37.746, 2500] },
  { name: 'Yosemite Falls', kind: 'waterfall', lon: -119.59693, lat: 37.75686, view: [-119.5965, 37.743, 180], look: [-119.5969, 37.7556, 1900] },
  { name: 'Bridalveil Fall', kind: 'waterfall', lon: -119.64667, lat: 37.71646, view: [-119.6515, 37.7215, 60], look: [-119.6466, 37.7155, 1300] },
  { name: 'Vernal Fall', kind: 'waterfall', lon: -119.54335, lat: 37.72723, view: [-119.5475, 37.73, 200], look: [-119.5434, 37.7272, 1500] },
  { name: 'Nevada Fall', kind: 'waterfall', lon: -119.53365, lat: 37.72416, view: [-119.54, 37.728, 250], look: [-119.5345, 37.7243, 1750] },
  { name: 'Yosemite Village', kind: 'village', lon: -119.5905, lat: 37.7448, view: [-119.593, 37.748, 90], look: [-119.5905, 37.7448, 1210] },
];

export const KIND_LABEL = {
  viewpoint: 'Viewpoint', peak: 'Peak', waterfall: 'Waterfall', village: 'Settlement',
  river: 'River', high: 'Highest point', low: 'Lowest point', saved: 'Saved view',
};

export function buildPlaces(terrain, isDefault) {
  const at = (lon, lat) => {
    const p = terrain.lonLatToWorld(lon, lat);
    p.y = terrain.heightAt(p.x, p.z);
    return p;
  };
  const inside = (p) => Math.abs(p.x) < terrain.halfW - 200 && Math.abs(p.z) < terrain.halfH - 200;

  if (isDefault) {
    return YOSEMITE.map((d) => {
      const pos = at(...d.view);
      pos.y += d.view[2];
      let look = at(d.lon, d.lat);
      if (d.look) {
        look = at(d.look[0], d.look[1]);
        look.y = d.look[2];
      }
      return { name: d.name, kind: d.kind, pos: at(d.lon, d.lat), view: { pos, look } };
    });
  }

  const osm = terrain.customSceneData?.osm ?? {};
  const places = (osm.places ?? [])
    .map((p) => ({ name: p.name, kind: p.kind, pos: at(p.lon, p.lat) }))
    .filter((p) => inside(p.pos));

  const { high, low } = extremes(terrain);
  if (!places.some((p) => p.kind === 'peak' && p.pos.distanceTo(high) < 400)) {
    places.unshift({ name: 'Highest point', kind: 'high', pos: high });
  }

  // the longest named rivers, marked at their middle
  const seen = new Set();
  [...(osm.waterways ?? [])]
    .filter((w) => w.name && w.type === 'river')
    .sort((a, b) => b.pts.length - a.pts.length)
    .forEach((w) => {
      if (seen.has(w.name) || seen.size >= 3) return;
      const pos = at(...w.pts[w.pts.length >> 1]);
      if (!inside(pos)) return;
      seen.add(w.name);
      places.push({ name: w.name, kind: 'river', pos });
    });
  places.push({ name: 'Lowest point', kind: 'low', pos: low });
  return places;
}

function extremes(terrain) {
  const { gridW, gridH, metersPerPx } = terrain.m;
  const margin = Math.ceil(210 / metersPerPx);
  let hi = -1, lo = -1;
  for (let r = margin; r < gridH - margin; r++) {
    for (let c = margin; c < gridW - margin; c++) {
      const i = r * gridW + c;
      if (hi < 0 || terrain.heights[i] > terrain.heights[hi]) hi = i;
      if (lo < 0 || terrain.heights[i] < terrain.heights[lo]) lo = i;
    }
  }
  const toWorld = (i) => new THREE.Vector3(
    (i % gridW) * metersPerPx - terrain.halfW,
    terrain.heights[i],
    Math.floor(i / gridW) * metersPerPx - terrain.halfH
  );
  return { high: toWorld(hi), low: toWorld(lo) };
}

// True when no terrain blocks the straight line between two points.
export function lineOfSight(terrain, from, to) {
  const steps = 48;
  for (let i = 1; i < steps; i++) {
    const f = i / steps;
    const y = from.y + (to.y - from.y) * f;
    if (terrain.heightAt(from.x + (to.x - from.x) * f, from.z + (to.z - from.z) * f) > y) return false;
  }
  return true;
}

// Where to stand to get a good look at a place: try a ring of positions,
// prefer an unobstructed view from open, lower ground.
export function viewFor(place, terrain) {
  if (place.view) return place.view;
  const big = place.kind === 'peak' || place.kind === 'high';
  const dist = big ? 1800 : 650;
  const look = place.pos.clone();
  look.y += big ? -60 : 10;
  let best = null;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const pos = new THREE.Vector3(look.x + Math.sin(a) * dist, 0, look.z + Math.cos(a) * dist);
    terrain.clampToBounds(pos);
    const reach = Math.hypot(pos.x - look.x, pos.z - look.z);
    if (reach < dist * 0.4) continue; // squashed against the scene edge
    const ground = terrain.heightAt(pos.x, pos.z);
    pos.y = Math.max(ground + 60, place.pos.y + (big ? 120 : 220));
    const score = (lineOfSight(terrain, pos, place.pos.clone().setY(place.pos.y + 20)) ? 0 : 1e5)
      + ground + (dist - reach);
    if (!best || score < best.score) best = { score, pos };
  }
  const pos = best?.pos ?? place.pos.clone().add(new THREE.Vector3(0, 300, 1));
  return { pos, look };
}

// --- saved views, per scene ---
const viewsKey = (sceneId) => `3d_valley_views:${sceneId}`;

export const savedViews = {
  // Imported zips feed this too, so drop anything malformed.
  list: (sceneId) => {
    const views = readJSON(viewsKey(sceneId), []);
    return Array.isArray(views)
      ? views.filter((v) => v && typeof v.name === 'string' && [v.x, v.y, v.z, v.yaw, v.pitch].every(Number.isFinite))
      : [];
  },
  save: (sceneId, views) => writeJSON(viewsKey(sceneId), views),
  remove: (sceneId) => {
    try { localStorage.removeItem(viewsKey(sceneId)); } catch { /* storage blocked */ }
  },
};
