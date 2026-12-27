import * as THREE from 'three';
import type { Terrain } from '../scene/terrain.ts';
import { readJSON, writeJSON } from '../shared/settings.ts';
import type { Angles } from './controls.ts';

// Places you can jump to: OpenStreetMap peaks/towns/viewpoints, landmarks derived
// from the elevation data (so every scene has some), and the user's own saved views.

export const KIND_LABEL = {
  viewpoint: 'Viewpoint',
  peak: 'Peak',
  waterfall: 'Waterfall',
  village: 'Settlement',
  river: 'River',
  high: 'Highest point',
  low: 'Lowest point',
  saved: 'Saved view',
};
export type PlaceKind = keyof typeof KIND_LABEL;

interface Landmark {
  name: string;
  kind: Exclude<PlaceKind, 'saved'>;
  pos: THREE.Vector3;
  saved?: undefined;
}

interface SavedPlace {
  name: string;
  kind: 'saved';
  pos: THREE.Vector3;
  saved: string; // id of the saved view
  angles: Angles;
}

export type Place = Landmark | SavedPlace;

export interface SavedView extends Angles {
  id: string;
  name: string;
  x: number;
  y: number;
  z: number;
}

export function buildPlaces(terrain: Terrain): Landmark[] {
  const at = (lon: number, lat: number) => {
    const p = terrain.lonLatToWorld(lon, lat);
    p.y = terrain.heightAt(p.x, p.z);
    return p;
  };
  const inside = (p: THREE.Vector3) => Math.abs(p.x) < terrain.halfW - 200 && Math.abs(p.z) < terrain.halfH - 200;

  const osm = terrain.sceneData.osm ?? {};
  const places: Landmark[] = (osm.places ?? [])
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

function extremes(terrain: Terrain) {
  const { gridW, gridH, metersPerPx } = terrain.m;
  const margin = Math.ceil(210 / metersPerPx);
  let hi = -1,
    lo = -1;
  for (let r = margin; r < gridH - margin; r++) {
    for (let c = margin; c < gridW - margin; c++) {
      const i = r * gridW + c;
      if (hi < 0 || terrain.heights[i] > terrain.heights[hi]) hi = i;
      if (lo < 0 || terrain.heights[i] < terrain.heights[lo]) lo = i;
    }
  }
  const toWorld = (i: number) =>
    new THREE.Vector3(
      (i % gridW) * metersPerPx - terrain.halfW,
      terrain.heights[i],
      Math.floor(i / gridW) * metersPerPx - terrain.halfH,
    );
  return { high: toWorld(hi), low: toWorld(lo) };
}

// True when no terrain blocks the straight line between two points.
export function lineOfSight(terrain: Terrain, from: THREE.Vector3, to: THREE.Vector3) {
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
export function viewFor(place: Place, terrain: Terrain) {
  const big = place.kind === 'peak' || place.kind === 'high';
  const dist = big ? 1800 : 650;
  const look = place.pos.clone();
  look.y += big ? -60 : 10;
  let best: { score: number; pos: THREE.Vector3 } | null = null;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const pos = new THREE.Vector3(look.x + Math.sin(a) * dist, 0, look.z + Math.cos(a) * dist);
    terrain.clampToBounds(pos);
    const reach = Math.hypot(pos.x - look.x, pos.z - look.z);
    if (reach < dist * 0.4) continue; // squashed against the scene edge
    const ground = terrain.heightAt(pos.x, pos.z);
    pos.y = Math.max(ground + 60, place.pos.y + (big ? 120 : 220));
    const score =
      (lineOfSight(terrain, pos, place.pos.clone().setY(place.pos.y + 20)) ? 0 : 1e5) + ground + (dist - reach);
    if (!best || score < best.score) best = { score, pos };
  }
  const pos = best?.pos ?? place.pos.clone().add(new THREE.Vector3(0, 300, 1));
  return { pos, look };
}

// --- saved views, per scene ---
const viewsKey = (sceneId: string) => `3d_valley_views:${sceneId}`;

export const savedViews = {
  // Imported zips feed this too, so drop anything malformed.
  list: (sceneId: string): SavedView[] => {
    const views = readJSON<unknown>(viewsKey(sceneId), []);
    return Array.isArray(views)
      ? views.filter(
          (v): v is SavedView =>
            v && typeof v.name === 'string' && [v.x, v.y, v.z, v.yaw, v.pitch].every(Number.isFinite),
        )
      : [];
  },
  save: (sceneId: string, views: SavedView[]) => writeJSON(viewsKey(sceneId), views),
  remove: (sceneId: string) => {
    try {
      localStorage.removeItem(viewsKey(sceneId));
    } catch {
      /* storage blocked */
    }
  },
};
