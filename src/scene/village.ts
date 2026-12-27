import * as THREE from 'three';
import { attachAtmo, ATMO, ATMO_FOG_PARS } from './atmosphere.ts';
import type { Building, LonLat, Road, Waterway } from '../data/types.ts';
import { roadStyle, chainWays, carriesTraffic } from '../data/roads.ts';
import type { Terrain } from './terrain.ts';

// The human layer, from real OpenStreetMap data:
//   · road centerlines draped over the DEM as ribbons — they overlay the roads
//     already visible in the satellite imagery, so alignment is free. Width,
//     surface and lane markings follow each road's OSM tags (see roads.ts)
//   · building footprints extruded into simple shaded blocks, with warm windows after dark
//   · slow traffic on the long roads (25 mph), instanced two-box cars that switch their headlights on at night
// Everything merges into six draw calls total.

const SAMPLE = 12; // meters between draped road samples
const ROAD_LIFT = 0.4; // meters above the DEM
const CAR_COLORS = [0xd8d8d4, 0xb8b9bd, 0x6e7076, 0x5b6470, 0x7a4a42, 0x49524a, 0xc9c3b4];

type Polyline = THREE.Vector3[]; // draped over the terrain

interface CarPath {
  run: Polyline;
  cum: number[]; // distance along the run at each point
  length: number;
}

interface Car {
  path: CarPath;
  s: number; // meters along the path
  dir: 1 | -1;
  speed: number;
  seg: number;
}

// The instanced cars and their lights, once there are roads to drive on
interface Traffic {
  mesh: THREE.InstancedMesh;
  lights: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
}

export class Village {
  terrain: Terrain;
  group = new THREE.Group();
  tint = new THREE.Color(1, 1, 1);
  time = { value: 0 };
  shaderTint = { value: new THREE.Color(1, 1, 1) };
  materials: { mat: THREE.MeshBasicMaterial; base: THREE.Color }[] = []; // tinted by the lighting presets
  carPathCandidates: { run: Polyline; length: number }[] = [];
  carPaths: CarPath[] = [];
  cars: Car[] = [];
  traffic: Traffic | null = null;
  windowMat: THREE.PointsMaterial | null = null;
  ready = false;
  loading: Promise<void>;

  constructor(scene: THREE.Scene, terrain: Terrain) {
    this.terrain = terrain;
    scene.add(this.group);
    this.loading = this.load(); // resolves once trees are cleared from roads and roofs
  }

  async load() {
    const data = this.terrain.sceneData.osm;
    if (!data) return;
    this.buildRoads(data.roads);
    this.buildBuildings(data.buildings);
    if (data.waterways) {
      this.buildRivers(data.waterways);
    }
    this.buildCars();
    this.setTint(this.tint);
    this.ready = true;
  }

  // Convert a lon/lat polyline to draped in-bounds world runs, resampled so
  // ribbons follow the terrain between OSM nodes.
  drapedRuns(pts: LonLat[], keepEvery = SAMPLE, lift = ROAD_LIFT) {
    const t = this.terrain;
    const inB = (p: THREE.Vector3) => Math.abs(p.x) < t.halfW - 260 && Math.abs(p.z) < t.halfH - 260;
    const runs: Polyline[] = [];
    let run: Polyline | null = null;
    let prev: THREE.Vector3 | null = null;
    for (const [lon, lat] of pts) {
      const p = t.lonLatToWorld(lon, lat);
      if (!inB(p)) {
        run = null;
        prev = null;
        continue;
      }
      if (!run) {
        run = [];
        runs.push(run);
      }
      if (prev) {
        const d = Math.hypot(p.x - prev.x, p.z - prev.z);
        for (let s = keepEvery; s < d; s += keepEvery) {
          const f = s / d;
          run.push(new THREE.Vector3(prev.x + (p.x - prev.x) * f, 0, prev.z + (p.z - prev.z) * f));
        }
      }
      run.push(p);
      prev = p;
    }
    for (const r of runs) for (const p of r) p.y = t.heightAt(p.x, p.z) + lift;
    return runs.filter((r) => r.length >= 2);
  }

  buildRoads(roads: Road[]) {
    const positions: number[] = [];
    const uvs: number[] = []; // meters: across from the center, along the road
    const looks: number[] = []; // surface id, width, lanes, rank
    const markings: number[] = []; // line style, one-way, wheel ruts, bridge
    const index: number[] = [];
    const dir = new THREE.Vector2();

    for (const road of roads) {
      const style = roadStyle(road);
      const { width, rank } = style;
      // higher classes sit slightly higher, so crossings don't flicker
      const lift = ROAD_LIFT + rank * 0.05;
      for (const run of this.drapedRuns(road.pts, SAMPLE, lift)) {
        const dists = [0];
        for (let i = 1; i < run.length; i++) dists.push(dists[i - 1] + run[i].distanceTo(run[i - 1]));
        const length = dists[dists.length - 1];
        if (length < 1) continue;
        if (width >= 2.5) this.clearForestAlong(run, width);
        const startY = run[0].y,
          endY = run[run.length - 1].y;

        const base = positions.length / 3;
        for (let i = 0; i < run.length; i++) {
          const p = run[i];
          const a = run[Math.max(0, i - 1)],
            b = run[Math.min(run.length - 1, i + 1)];
          dir.set(b.x - a.x, b.z - a.z).normalize();
          const px = -dir.y,
            pz = dir.x; // perpendicular in xz
          const hL = this.terrain.heightAt(p.x + px * width * 0.5, p.z + pz * width * 0.5);
          const hR = this.terrain.heightAt(p.x - px * width * 0.5, p.z - pz * width * 0.5);
          // follow the cross-slope a little so the ribbon hugs banked ground
          let yL = p.y * 0.4 + (hL + lift) * 0.6;
          let yR = p.y * 0.4 + (hR + lift) * 0.6;
          if (style.bridge) {
            // a level deck from bank to bank, not down into the river
            const deck = startY + (endY - startY) * (dists[i] / length);
            yL = Math.max(yL, deck);
            yR = Math.max(yR, deck);
          }
          positions.push(p.x + px * width * 0.5, yL, p.z + pz * width * 0.5);
          positions.push(p.x - px * width * 0.5, yR, p.z - pz * width * 0.5);
          uvs.push(-width / 2, dists[i], width / 2, dists[i]);
          for (let side = 0; side < 2; side++) {
            looks.push(style.surface, width, style.lanes, rank);
            markings.push(style.lines, +style.oneway, +style.ruts, +style.bridge);
          }
          if (i > 0) {
            const k = base + i * 2;
            index.push(k - 2, k - 1, k, k - 1, k + 1, k);
          }
        }
      }
    }

    // Cars follow whole roads, however often the surface or lanes change.
    this.carPathCandidates = [];
    for (const road of chainWays(
      roads.filter((r) => carriesTraffic(r) && roadStyle(r).width >= 5),
      ['name', 'type'],
    )) {
      for (const run of this.drapedRuns(road.pts)) {
        let length = 0;
        for (let i = 1; i < run.length; i++) length += run[i].distanceTo(run[i - 1]);
        if (length > 1500) this.carPathCandidates.push({ run, length });
      }
    }

    if (!positions.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    geo.setAttribute('aLook', new THREE.BufferAttribute(new Float32Array(looks), 4));
    geo.setAttribute('aMarks', new THREE.BufferAttribute(new Float32Array(markings), 4));
    geo.setIndex(positions.length / 3 > 65000 ? new THREE.BufferAttribute(new Uint32Array(index), 1) : index);

    // center lines are yellow in North America, white nearly everywhere else
    const { bbox } = this.terrain.m;
    const yellow = bbox.east < -50 && bbox.south > 14;

    const mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      transparent: true, // ragged dirt edges, and thin trails fading with distance
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
      uniforms: {
        uTint: this.shaderTint,
        uCenterLine: { value: yellow ? new THREE.Color(0.85, 0.65, 0.15) : new THREE.Color(0.82, 0.82, 0.82) },
        ...ATMO.uniforms,
      },
      vertexShader: `
        attribute vec4 aLook, aMarks;
        varying vec2 vRoad;
        varying vec3 vWorld;
        varying vec4 vLook, vMarks;
        void main() {
          vRoad = uv;
          vLook = aLook;
          vMarks = aMarks;
          vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z -= aLook.w * 3e-7 * gl_Position.w; // bigger road wins at a crossing
        }
      `,
      fragmentShader: `
        uniform vec3 uTint, uCenterLine, uAtmoFogColor;
        varying vec2 vRoad;   // meters from the center line, meters along
        varying vec3 vWorld;
        varying vec4 vLook, vMarks;

        ${ATMO_FOG_PARS}

        // sine-free hash: the usual sin() one shows a visible grid at world scale
        float hash(vec2 p) {
          vec3 q = fract(vec3(p.xyx) * 0.1031);
          q += dot(q, q.yzx + 33.33);
          return fract((q.x + q.y) * q.z);
        }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
                     mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        // two octaves, turned so their grids never line up
        float grain(vec2 p) {
          return noise(p) * 0.6 + noise(mat2(0.8, -0.6, 0.6, 0.8) * p * 2.3) * 0.4 - 0.5;
        }
        // stripe of half-width w at distance d; fainter once it is under a pixel wide
        float stripe(float d, float w, float aa) {
          return (1.0 - smoothstep(w, w + aa, abs(d))) * min(1.0, 2.0 * w / aa + 0.1);
        }
        // thin joint every "size" meters; blends out before it can shimmer
        float joint(float x, float size, float w, float aa) {
          float d = (0.5 - abs(fract(x / size) - 0.5)) * size;
          return stripe(d, w, aa) * (1.0 - smoothstep(size * 0.25, size * 0.6, aa));
        }

        void main() {
          int surface = int(vLook.x + 0.5);
          float width = vLook.y, lanes = floor(vLook.z + 0.5);
          float x = vRoad.x, along = vRoad.y;
          float aaX = max(fwidth(x), 0.02), aaY = max(fwidth(along), 0.02);
          float dist = length(vWorld - cameraPosition);
          float edge = width * 0.5 - abs(x); // meters in from the edge

          float px = max(aaX, aaY); // fine detail blends out before it can shimmer
          float fine = grain(vWorld.xz * 9.0) * (1.0 - smoothstep(0.08, 0.3, px));
          float mid = grain(vWorld.xz * 1.7) * (1.0 - smoothstep(0.4, 1.5, px));
          float broad = grain(vWorld.xz * 0.12);
          float alpha = 1.0;
          vec3 col;

          if (surface == 0) {          // asphalt: major roads darker and newer
            col = vec3(0.27, 0.275, 0.28) - vLook.w * 0.014;
            col += fine * 0.05 + mid * 0.04 + broad * 0.05;
          } else if (surface == 1) {   // concrete slabs
            col = vec3(0.56, 0.55, 0.52) + fine * 0.05 + broad * 0.07;
            col *= 1.0 - 0.35 * joint(along, 5.0, 0.04, aaY);
          } else if (surface == 2) {   // paving stones, staggered rows
            float row = floor(along / 0.4);
            float sx = x + mod(row, 2.0) * 0.3;
            col = vec3(0.50, 0.46, 0.41) + broad * 0.05;
            float near = 1.0 - smoothstep(0.1, 0.35, px);
            col += (hash(vec2(floor(sx / 0.6), row)) - 0.5) * 0.12 * near;
            col *= 1.0 - 0.4 * max(joint(along, 0.4, 0.015, aaY), joint(sx, 0.6, 0.015, aaX));
          } else if (surface == 3) {   // gravel
            col = vec3(0.52, 0.48, 0.41) + fine * 0.16 + mid * 0.08 + broad * 0.06;
          } else if (surface == 4) {   // dirt
            col = vec3(0.40, 0.34, 0.26) + fine * 0.07 + mid * 0.10 + broad * 0.08;
          } else if (surface == 5) {   // wooden planks
            col = vec3(0.45, 0.34, 0.23) + (hash(vec2(floor(along / 0.25), 3.0)) - 0.5) * 0.08;
            col *= 1.0 - 0.5 * joint(along, 0.25, 0.012, aaY);
          } else {                     // steps: a lit tread, a shaded riser
            col = vec3(0.50, 0.48, 0.44) + fine * 0.05;
            col *= 1.0 - 0.5 * joint(along, 0.5, 0.07, aaY);
          }

          if (surface == 3 || surface == 4) {
            // vehicle tracks: two worn ruts with a grassy strip between them
            if (vMarks.z > 0.5) {
              float grass = (1.0 - smoothstep(0.2, 0.55, abs(x) + mid * 0.3));
              col = mix(col, vec3(0.25, 0.28, 0.14) + mid * 0.08, grass * 0.75);
              col *= 1.0 - 0.14 * stripe(abs(x) - 0.85, 0.2, 0.25);
            }
            // no kerb: the edge breaks up into the ground
            alpha *= smoothstep(0.0, min(0.7, width * 0.3), edge + mid * min(0.8, width * 0.35));
          }

          // painted lines, in real meters so they stay the same on any width
          if (vMarks.x > 0.5 && width > 4.0) {
            vec3 white = vec3(0.82);
            float dash = mix(step(0.45, fract(along / 9.0)), 0.55, smoothstep(1.0, 4.0, aaY));
            float inset = vMarks.x > 1.5 ? 0.45 : 0.0; // room for the edge lines
            float usable = width - inset * 2.0;
            float laneW = usable / max(lanes, 1.0);
            if (lanes > 1.5) {
              float u = (x + usable * 0.5) / laneW;
              float k = floor(u + 0.5);
              if (k > 0.5 && k < lanes - 0.5) {
                bool center = vMarks.y < 0.5 && abs(k - floor(lanes * 0.5)) < 0.1;
                // four lanes and up: solid line between the two directions
                float on = center && lanes > 3.5 ? 1.0 : dash;
                col = mix(col, center ? uCenterLine : white, stripe((u - k) * laneW, 0.07, aaX) * on);
              }
            }
            if (vMarks.x > 1.5) col = mix(col, white, stripe(edge - 0.3, 0.06, aaX));
          }
          // bridges: pale parapet along both sides
          if (vMarks.w > 0.5) col = mix(col, vec3(0.62, 0.60, 0.56), stripe(edge, 0.18, aaX));

          // trails are thinner than a pixel from far away: fade instead of flicker
          if (vLook.w < 1.5) alpha *= 1.0 - smoothstep(width * 500.0, width * 1100.0, dist);
          if (alpha < 0.02) discard;

          gl_FragColor = vec4(atmoApply(col * uTint, uAtmoFogColor, vWorld, cameraPosition), alpha);
        }
      `,
    });

    mat.toneMapped = false;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  buildBuildings(buildings: Building[]) {
    const t = this.terrain;
    const WALLS = [0x7d6c57, 0x71655a, 0x83755f, 0x6c5e4c].map((c) => new THREE.Color(c));
    const ROOFS = [0x4a4338, 0x3f4438, 0x45403c].map((c) => new THREE.Color(c));
    const SUN = new THREE.Vector2(0.5, -0.86); // fixed bake direction for wall shading

    const positions: number[] = [];
    const colors: number[] = [];
    const index: number[] = [];
    const winPts: number[] = [];
    const c = new THREE.Color();

    for (let bi = 0; bi < buildings.length; bi++) {
      const b = buildings[bi];
      const ring = b.pts.slice();
      if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1])
        ring.pop();
      if (ring.length < 3) continue;
      const world = ring.map(([lon, lat]) => t.lonLatToWorld(lon, lat));
      if (world.some((p) => Math.abs(p.x) > t.halfW - 260 || Math.abs(p.z) > t.halfH - 260)) continue;

      let ground = Infinity;
      for (const p of world) ground = Math.min(ground, t.heightAt(p.x, p.z));
      this.punchForest(world); // no trees through roofs
      // shoelace area for a default height
      let area = 0;
      for (let i = 0; i < world.length; i++) {
        const a = world[i],
          d = world[(i + 1) % world.length];
        area += a.x * d.z - d.x * a.z;
      }
      area = Math.abs(area) / 2;
      const h = b.levels ? b.levels * 3.3 + 1.2 : area > 600 ? 7.5 : area > 150 ? 5.4 : 4.2;
      const top = ground + h;
      const wall = WALLS[bi % WALLS.length];
      const roof = ROOFS[(bi * 7) % ROOFS.length];

      for (let i = 0; i < world.length; i++) {
        const a = world[i],
          d = world[(i + 1) % world.length];
        const ex = d.x - a.x,
          ez = d.z - a.z;
        const el = Math.hypot(ex, ez) || 1;
        const nx = ez / el,
          nz = -ex / el; // wall normal
        const lit = 0.74 + 0.26 * Math.max(0, nx * SUN.x + nz * SUN.y);
        const k = positions.length / 3;
        positions.push(a.x, ground - 1.5, a.z, d.x, ground - 1.5, d.z, d.x, top, d.z, a.x, top, a.z);
        c.copy(wall).multiplyScalar(lit);
        for (let v = 0; v < 4; v++)
          colors.push(c.r * (v < 2 ? 0.82 : 1), c.g * (v < 2 ? 0.82 : 1), c.b * (v < 2 ? 0.82 : 1));
        index.push(k, k + 1, k + 2, k, k + 2, k + 3);
        // a window or two on the longer walls, lit after dark
        if (el > 6 && winPts.length / 3 < 3600 && (bi + i) % 2 === 0) {
          const f = 0.3 + ((bi * 13 + i * 7) % 40) / 100;
          winPts.push(a.x + ex * f + nx * 0.35, ground + h * 0.55, a.z + ez * f + nz * 0.35);
        }
      }
      const k0 = positions.length / 3;
      const contour = world.map((p) => new THREE.Vector2(p.x, p.z));
      for (const p of world) {
        positions.push(p.x, top, p.z);
        colors.push(roof.r, roof.g, roof.b);
      }
      for (const [fa, fb, fc] of THREE.ShapeUtils.triangulateShape(contour, [])) {
        index.push(k0 + fa, k0 + fb, k0 + fc);
      }
    }
    if (!positions.length) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    mat.toneMapped = false;
    attachAtmo(mat);
    this.materials.push({ mat, base: new THREE.Color(0xffffff) });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.group.add(mesh);

    // warm windows, visible at dusk and night
    const wgeo = new THREE.BufferGeometry();
    wgeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(winPts), 3));
    this.windowMat = new THREE.PointsMaterial({
      color: 0xffc983,
      size: 3.2,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    this.windowMat.toneMapped = false;
    const windows = new THREE.Points(wgeo, this.windowMat);
    windows.frustumCulled = false;
    this.group.add(windows);
  }

  buildRivers(waterways: Waterway[]) {
    const positions: number[] = [];
    const uvs: number[] = [];
    const index: number[] = [];
    const dir = new THREE.Vector2();

    const RIVER_WIDTH: Record<string, number | undefined> = { river: 18.0, stream: 4.5, canal: 6.0 };
    const RIVER_LIFT = 0.15;

    for (const way of waterways) {
      const width = RIVER_WIDTH[way.type] ?? 6.0;
      const runs = this.drapedRuns(way.pts, SAMPLE, RIVER_LIFT);
      if (width >= 6) for (const run of runs) this.clearForestAlong(run, width); // small streams run under the canopy
      for (const run of runs) {
        let cumDist = 0;
        const dists = [0];
        for (let i = 1; i < run.length; i++) {
          cumDist += run[i].distanceTo(run[i - 1]);
          dists.push(cumDist);
        }

        const base = positions.length / 3;
        for (let i = 0; i < run.length; i++) {
          const p = run[i];
          const a = run[Math.max(0, i - 1)],
            b = run[Math.min(run.length - 1, i + 1)];
          dir.set(b.x - a.x, b.z - a.z).normalize();
          const px = -dir.y,
            pz = dir.x; // perpendicular in xz

          const hL = this.terrain.heightAt(p.x + px * width * 0.5, p.z + pz * width * 0.5);
          const hR = this.terrain.heightAt(p.x - px * width * 0.5, p.z - pz * width * 0.5);

          const yL = p.y * 0.4 + (hL + RIVER_LIFT) * 0.6;
          const yR = p.y * 0.4 + (hR + RIVER_LIFT) * 0.6;

          positions.push(p.x + px * width * 0.5, yL, p.z + pz * width * 0.5);
          positions.push(p.x - px * width * 0.5, yR, p.z - pz * width * 0.5);

          // UV coordinates: U goes 0 -> 1, V is cumulative distance along the river
          const v = dists[i] / 30.0;
          uvs.push(0, v);
          uvs.push(1, v);

          if (i > 0) {
            const k = base + i * 2;
            index.push(k - 2, k - 1, k, k - 1, k + 1, k);
          }
        }
      }
    }

    if (!positions.length) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    geo.setIndex(positions.length / 3 > 65000 ? new THREE.BufferAttribute(new Uint32Array(index), 1) : index);

    // ShaderMaterial for flowing water
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1.5,
      polygonOffsetUnits: -3,
      uniforms: {
        uTime: this.time,
        uTint: this.shaderTint,
        ...ATMO.uniforms,
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorld;
        void main() {
          vUv = uv;
          vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uTint;
        uniform vec3 uAtmoFogColor;
        varying vec2 vUv;
        varying vec3 vWorld;
        
        ${ATMO_FOG_PARS}

        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
                     mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }

        void main() {
          // Flow animation along river length (vUv.y)
          float flow = vUv.y * 3.5 - uTime * 0.95;
          vec2 p = vec2(vUv.x * 3.5, flow);
          float ripple = noise(p) * 0.55 + noise(p * vec2(2.1, 1.6) + 3.1) * 0.35 + noise(p * vec2(4.5, 2.5) + 7.7) * 0.1;
          ripple = smoothstep(0.18, 0.78, ripple);

          // Deep river water color mixed with lighter rippling water
          vec3 waterCol = mix(vec3(0.08, 0.22, 0.35), vec3(0.18, 0.40, 0.55), ripple * 0.45);

          // Foam on the edges
          float edge = sin(vUv.x * 3.14159);
          float foam = smoothstep(0.28, 0.0, edge) * 0.35;
          waterCol = mix(waterCol, vec3(0.9, 0.95, 1.0), foam * (0.35 + 0.65 * noise(vec2(vUv.x * 8.0, flow * 1.8))));

          // Apply atmospheric fog
          vec3 col = atmoApply(waterCol * uTint, uAtmoFogColor, vWorld, cameraPosition);
          
          // River is semi-transparent, showing the satellite texture underneath
          float alpha = 0.72 + 0.20 * ripple;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    mat.toneMapped = false;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 2;
    this.group.add(mesh);
  }

  buildCars() {
    const paths = this.carPathCandidates.sort((a, b) => b.length - a.length).slice(0, 7);
    this.carPathCandidates = [];
    if (!paths.length) return;
    for (const p of paths) {
      // cumulative arc length for constant-speed driving
      const cum = [0];
      for (let i = 1; i < p.run.length; i++) cum.push(cum[i - 1] + p.run[i].distanceTo(p.run[i - 1]));
      this.carPaths.push({ run: p.run, cum, length: p.length });
    }
    const totalKm = this.carPaths.reduce((s, p) => s + p.length, 0) / 1000;
    const N = Math.min(28, Math.max(8, Math.round(totalKm * 0.7)));
    for (let i = 0; i < N; i++) {
      const path = this.carPaths[i % this.carPaths.length];
      this.cars.push({
        path,
        s: 40 + Math.random() * (path.length - 80),
        dir: Math.random() < 0.5 ? 1 : -1,
        speed: 10 + Math.random() * 2.5, // ~25 mph valley limit
        seg: 0,
      });
    }

    const mat = new THREE.MeshBasicMaterial({ vertexColors: true });
    mat.toneMapped = false;
    attachAtmo(mat);
    this.materials.push({ mat, base: new THREE.Color(0xffffff) });
    const mesh = new THREE.InstancedMesh(makeCarGeometry(), mat, N);
    mesh.frustumCulled = false;
    const col = new THREE.Color();
    for (let i = 0; i < N; i++) {
      mesh.setColorAt(i, col.set(CAR_COLORS[i % CAR_COLORS.length]));
    }
    this.group.add(mesh);

    // head/tail lights: 4 points per car, positions rewritten each frame
    const lgeo = new THREE.BufferGeometry();
    const pos = new Float32Array(N * 4 * 3);
    const col2 = new Float32Array(N * 4 * 3);
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < 4; j++) {
        const o = (i * 4 + j) * 3;
        const head = j < 2;
        col2[o] = head ? 1 : 0.9;
        col2[o + 1] = head ? 0.93 : 0.08;
        col2[o + 2] = head ? 0.75 : 0.06;
      }
    }
    lgeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    lgeo.setAttribute('color', new THREE.BufferAttribute(col2, 3));
    const lightMat = new THREE.PointsMaterial({
      vertexColors: true,
      size: 2.4,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    lightMat.toneMapped = false;
    const lights = new THREE.Points(lgeo, lightMat);
    lights.frustumCulled = false;
    this.group.add(lights);
    this.traffic = { mesh, lights };
  }

  // Zero the imagery-derived tree-density mask under a building footprint
  // (dark roofs classify as canopy, which grew trees through the village).
  punchForest(world: THREE.Vector3[]) {
    const t = this.terrain;
    if (!t.forest) return;
    const { gridW, gridH, metersPerPx } = t.m;
    let x0 = Infinity,
      x1 = -Infinity,
      z0 = Infinity,
      z1 = -Infinity;
    for (const p of world) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z);
      z1 = Math.max(z1, p.z);
    }
    const pad = 3;
    const c0 = Math.max(0, Math.floor((x0 - pad + t.halfW) / metersPerPx));
    const c1 = Math.min(gridW - 1, Math.ceil((x1 + pad + t.halfW) / metersPerPx));
    const r0 = Math.max(0, Math.floor((z0 - pad + t.halfH) / metersPerPx));
    const r1 = Math.min(gridH - 1, Math.ceil((z1 + pad + t.halfH) / metersPerPx));
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) t.forest[r * gridW + c] = 0;
    }
  }

  // No trees on a road or in a river: clear the forest mask under a ribbon.
  clearForestAlong(run: Polyline, width: number) {
    const t = this.terrain;
    if (!t.forest) return;
    const { gridW, gridH, metersPerPx } = t.m;
    const step = metersPerPx / 2;
    const half = width / 2 + 0.5;
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1],
        b = run[i];
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (!length) continue;
      const px = -(b.z - a.z) / length,
        pz = (b.x - a.x) / length;
      const across = Math.ceil((2 * half) / step);
      for (let s = 0; s <= length; s += step) {
        for (let k = 0; k <= across; k++) {
          const off = -half + (2 * half * k) / across;
          const c = Math.round((a.x + ((b.x - a.x) * s) / length + px * off + t.halfW) / metersPerPx);
          const r = Math.round((a.z + ((b.z - a.z) * s) / length + pz * off + t.halfH) / metersPerPx);
          if (c >= 0 && r >= 0 && c < gridW && r < gridH) t.forest[r * gridW + c] = 0;
        }
      }
    }
  }

  setTint(color: THREE.Color) {
    this.tint.copy(color);
    this.shaderTint.value.copy(color);
    for (const { mat, base } of this.materials) mat.color.copy(base).multiply(color);
  }

  update(dt: number, night: number, snow: number) {
    if (!this.ready) return;
    this.time.value += dt;
    if (this.windowMat) this.windowMat.opacity = Math.min(1, night * 1.3) * 0.9;
    if (!this.traffic) return;

    const m4 = this._m4,
      e = this._e,
      q = this._q,
      v = this._v;
    const { mesh, lights } = this.traffic;
    const lightPos = lights.geometry.attributes.position;
    const slow = 1 - 0.45 * snow;
    this.cars.forEach((car, i) => {
      car.s += car.speed * slow * car.dir * dt;
      if (car.s > car.path.length - 30) {
        car.s = car.path.length - 30;
        car.dir = -1;
      }
      if (car.s < 30) {
        car.s = 30;
        car.dir = 1;
      }
      const { run, cum } = car.path;
      while (car.seg < run.length - 2 && cum[car.seg + 1] < car.s) car.seg++;
      while (car.seg > 0 && cum[car.seg] > car.s) car.seg--;
      const a = run[car.seg],
        b = run[car.seg + 1];
      const f = (car.s - cum[car.seg]) / Math.max(cum[car.seg + 1] - cum[car.seg], 0.01);
      v.lerpVectors(a, b, f);
      const dx = (b.x - a.x) * car.dir,
        dy = (b.y - a.y) * car.dir,
        dz = (b.z - a.z) * car.dir;
      const horiz = Math.hypot(dx, dz) || 1;
      // drive on the right: offset half a lane from the centerline
      const lane = 1.9;
      v.x += (dz / horiz) * lane;
      v.z += (-dx / horiz) * lane;
      const yaw = Math.atan2(dz, dx);
      e.set(0, -yaw, Math.atan2(dy, horiz), 'YZX');
      q.setFromEuler(e);
      m4.compose(v, q, ONE);
      mesh.setMatrixAt(i, m4);
      for (let j = 0; j < 4; j++) {
        this._v2.copy(LIGHT_OFFSETS[j]).applyMatrix4(m4);
        lightPos.setXYZ(i * 4 + j, this._v2.x, this._v2.y, this._v2.z);
      }
    });
    mesh.instanceMatrix.needsUpdate = true;
    lightPos.needsUpdate = true;
    lights.material.opacity = Math.min(1, night * 1.5) * 0.9;
  }

  _m4 = new THREE.Matrix4();
  _e = new THREE.Euler();
  _q = new THREE.Quaternion();
  _v = new THREE.Vector3();
  _v2 = new THREE.Vector3();
}

const ONE = new THREE.Vector3(1, 1, 1);
const LIGHT_OFFSETS = [
  new THREE.Vector3(2.15, 0.62, 0.55), // headlights
  new THREE.Vector3(2.15, 0.62, -0.55),
  new THREE.Vector3(-2.2, 0.7, 0.5), // taillights
  new THREE.Vector3(-2.2, 0.7, -0.5),
];

// A car as two shaded boxes (body + cabin), ~4.4 m long, facing +X.
function makeCarGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  const addBox = (w: number, h: number, d: number, x: number, y: number, z: number, shade: number) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    const n = g.attributes.normal;
    const colors = new Float32Array(n.count * 3);
    for (let i = 0; i < n.count; i++) {
      const ny = n.getY(i);
      const v = shade * (ny > 0.5 ? 1 : ny < -0.5 ? 0.5 : 0.78);
      colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = v;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(g);
  };
  addBox(4.4, 0.95, 1.82, 0, 0.82, 0, 1.0); // body
  addBox(2.3, 0.62, 1.6, -0.25, 1.6, 0, 0.55); // cabin (glass-dark)
  // tiny merge without pulling in BufferGeometryUtils
  const merged = new THREE.BufferGeometry();
  const pos: number[] = [],
    col: number[] = [],
    idx: number[] = [];
  for (const g of parts) {
    const base = pos.length / 3;
    pos.push(...g.attributes.position.array);
    col.push(...g.attributes.color.array);
    for (const i of g.index!.array) idx.push(base + i);
  }
  merged.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  merged.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  merged.setIndex(idx);
  return merged;
}
