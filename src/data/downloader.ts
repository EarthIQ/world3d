import { db } from './db.ts';
import type {
  Bbox,
  Building,
  Chunk,
  LonLat,
  Manifest,
  OnProgress,
  OsmData,
  OsmPlace,
  OsmTags,
  Road,
  SceneData,
  Waterway,
} from './types.ts';
import { roadQuery, roadFromTags, chainWays, ROAD_PROPS } from './roads.ts';
import { greenness, darkness, fetchLandCover, forestMask, type DecodedImage } from './forest-cover.ts';
import { context2d } from '../shared/dom.ts';

const ELEV_ZOOM = 14; // ~7.6 m/sample
const IMG_ZOOM = 15; // ~3.8 m/px
const CHUNK_TILES = 2; // terrain chunk = 2x2 elevation tiles = 512x512 samples
const TILE = 256;

const ELEV_URL = (z: number, x: number, y: number) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const IMG_URL = (z: number, x: number, y: number) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const OVERPASS_ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

const EARTH_CIRCUMFERENCE = 40075016.686;

const lon2tile = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
const lat2tile = (lat: number, z: number) => {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * 2 ** z;
};

// Rough saved size per terrain chunk: 0.5 MB of heights plus imagery.
const MB_PER_CHUNK = 0.8;
const PARALLEL = 8;

function gridFor(bbox: Bbox) {
  const x0 = Math.floor(lon2tile(bbox.west, ELEV_ZOOM));
  let x1 = Math.floor(lon2tile(bbox.east, ELEV_ZOOM));
  const y0 = Math.floor(lat2tile(bbox.north, ELEV_ZOOM));
  let y1 = Math.floor(lat2tile(bbox.south, ELEV_ZOOM));

  // Align grid to chunk boundary (even tile offsets)
  if ((x1 - x0 + 1) % CHUNK_TILES) x1++;
  if ((y1 - y0 + 1) % CHUNK_TILES) y1++;
  return { x0, y0, cols: x1 - x0 + 1, rows: y1 - y0 + 1 };
}

export function estimateSizeMB(bbox: Bbox) {
  const { cols, rows } = gridFor(bbox);
  return ((cols * rows) / CHUNK_TILES ** 2) * MB_PER_CHUNK;
}

// The source tiles contain stray bad samples, sometimes a whole row of them
// (e.g. north of Everest), that would show up as kilometre-deep trenches. Real
// ground never jumps this far from both neighbours within one sample.
const MAX_JUMP = 500; // meters

export function repairElevation(heights: Float32Array, w: number, h: number) {
  const src = heights.slice();
  const far = (a: number, b: number) => Math.abs(a - b) > MAX_JUMP;
  // value the sample should have along one axis, or null if it looks fine
  const expected = (i: number, pos: number, size: number, stride: number) => {
    if (pos > 0 && pos < size - 1) {
      const a = src[i - stride],
        b = src[i + stride];
      return far(src[i], a) && far(src[i], b) && !far(a, b) ? (a + b) / 2 : null;
    }
    const dir = pos === 0 ? stride : -stride; // grid edge: trust the two samples inside
    const a = src[i + dir],
      b = src[i + 2 * dir];
    return far(src[i], a) && !far(a, b) ? a : null;
  };
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const fixed = expected(i, r, h, w) ?? expected(i, c, w, 1);
      if (fixed !== null) heights[i] = fixed;
    }
  }
}

// Run job(item) for every item, a few at a time.
async function runParallel<T>(items: T[], job: (item: T) => Promise<void>) {
  const queue = items.slice();
  const worker = async () => {
    try {
      while (queue.length) await job(queue.shift()!);
    } catch (err) {
      queue.length = 0; // stop the other workers too
      throw err;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
}

async function loadImage(url: string, signal?: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await loadImageOnce(url);
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
}

function loadImageOnce(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load tile image: ${url}`));
    img.src = url;
  });
}

// An encoded copy of a canvas, or null if the browser cannot make one.
function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number) {
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
}

// Read a land-cover PNG back as exact class numbers.
async function decodePng(res: Response): Promise<DecodedImage> {
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const { width, height } = bmp;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = context2d(canvas, { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return { data: ctx.getImageData(0, 0, width, height).data, width, height, channels: 4 };
}

// A node or way in the Overpass API's answer.
interface OverpassElement {
  type: string;
  lon: number; // nodes only
  lat: number;
  geometry?: { lon: number; lat: number }[]; // ways only
  tags?: OsmTags;
}

// Returns { id, warnings }: warnings list layers that could not be downloaded.
export async function downloadScene(bbox: Bbox, name: string, onProgress: OnProgress, signal?: AbortSignal) {
  const warnings: string[] = [];
  onProgress('Calculating grids...', 0);

  const { x0, y0, cols, rows } = gridFor(bbox);
  const gridW = cols * TILE;
  const gridH = rows * TILE;

  const latCenter = (bbox.north + bbox.south) / 2;
  const k = Math.cos((latCenter * Math.PI) / 180);
  const mercPerPx = EARTH_CIRCUMFERENCE / 2 ** ELEV_ZOOM / TILE;
  const metersPerPx = mercPerPx * k;

  const HEIGHT_OFFSET = -1000;

  // 1. Download elevation tiles
  onProgress('Downloading terrain elevation...', 10);
  const heights = new Float32Array(gridW * gridH);
  const totalElevTiles = cols * rows;
  let downloadedElevTiles = 0;

  const elevTiles: [number, number][] = [];
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) elevTiles.push([tx, ty]);

  await runParallel(elevTiles, async ([tx, ty]) => {
    // a hole in the elevation would be a kilometre-deep pit, so failures abort
    const img = await loadImage(ELEV_URL(ELEV_ZOOM, x0 + tx, y0 + ty), signal);
    const canvas = document.createElement('canvas');
    canvas.width = TILE;
    canvas.height = TILE;
    const ctx = context2d(canvas, { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const imgData = ctx.getImageData(0, 0, TILE, TILE).data;

    for (let py = 0; py < TILE; py++) {
      for (let px = 0; px < TILE; px++) {
        const s = (py * TILE + px) * 4;
        const h = imgData[s] * 256 + imgData[s + 1] + imgData[s + 2] / 256 - 32768;
        heights[(ty * TILE + py) * gridW + (tx * TILE + px)] = h;
      }
    }
    downloadedElevTiles++;
    onProgress(
      `Downloading terrain elevation (${downloadedElevTiles}/${totalElevTiles})...`,
      10 + 30 * (downloadedElevTiles / totalElevTiles),
    );
  });

  repairElevation(heights, gridW, gridH);

  let min = Infinity,
    max = -Infinity;
  for (const h of heights) {
    if (h < min) min = h;
    if (h > max) max = h;
  }

  // 0.1 m steps in 16 bits reach 5553 m; higher terrain needs coarser steps
  const HEIGHT_SCALE = max > 5500 ? 0.2 : 0.1;
  const encodedHeights = new Uint16Array(gridW * gridH);
  for (let i = 0; i < heights.length; i++) {
    encodedHeights[i] = Math.max(0, Math.min(65535, Math.round((heights[i] - HEIGHT_OFFSET) / HEIGHT_SCALE)));
  }

  // 2. Chunks and imagery textures
  const ccols = cols / CHUNK_TILES;
  const crows = rows / CHUNK_TILES;
  const chunkList: Chunk[] = [];
  const textures: SceneData['textures'] = {};
  const green = new Uint8Array(gridW * gridH);
  const dark = new Uint8Array(gridW * gridH);

  // runs alongside the imagery download; a failure is handled when it is needed
  const grid = { elevZoom: ELEV_ZOOM, tileX0: x0, tileY0: y0, tileSize: TILE, gridW, gridH, metersPerPx };
  const coverJob = fetchLandCover(grid, decodePng, signal).catch((err) => {
    console.warn('Land cover unavailable', err);
    return null;
  });

  onProgress('Downloading satellite imagery...', 40);
  const totalChunks = ccols * crows;
  let finishedChunks = 0;
  let missingImagery = 0;

  for (let cy = 0; cy < crows; cy++) {
    for (let cx = 0; cx < ccols; cx++) {
      chunkList.push({ cx, cy, step: 1 });

      const factor = 2 ** (IMG_ZOOM - ELEV_ZOOM) * CHUNK_TILES; // 2 * 2 = 4 tiles per side
      const size = factor * TILE; // 1024 px

      const chunkCanvas = document.createElement('canvas');
      chunkCanvas.width = size;
      chunkCanvas.height = size;
      const chunkCtx = context2d(chunkCanvas);

      const imageTiles: [number, number][] = [];
      for (let j = 0; j < factor; j++) for (let i = 0; i < factor; i++) imageTiles.push([i, j]);
      await runParallel(imageTiles, async ([i, j]) => {
        const ix = (x0 + cx * CHUNK_TILES) * 2 ** (IMG_ZOOM - ELEV_ZOOM) + i;
        const iy = (y0 + cy * CHUNK_TILES) * 2 ** (IMG_ZOOM - ELEV_ZOOM) + j;
        try {
          chunkCtx.drawImage(await loadImage(IMG_URL(IMG_ZOOM, ix, iy), signal), i * TILE, j * TILE);
        } catch (err) {
          if (signal?.aborted) throw err;
          missingImagery++;
        }
      });

      // Measure vegetation in the imagery pixels
      const chunkImgData = chunkCtx.getImageData(0, 0, size, size).data;
      const span = TILE * CHUNK_TILES; // 512 height samples per chunk
      const pps = size / span; // 1024 / 512 = 2 pixels per height sample
      for (let sy = 0; sy < span; sy++) {
        for (let sx = 0; sx < span; sx++) {
          let sum = 0;
          let sumDark = 0;
          for (let j = 0; j < pps; j++) {
            for (let i = 0; i < pps; i++) {
              const p = ((sy * pps + j) * size + sx * pps + i) * 4;
              const s = greenness(chunkImgData[p], chunkImgData[p + 1], chunkImgData[p + 2]);
              sum += s;
              sumDark += s * darkness(chunkImgData[p], chunkImgData[p + 1], chunkImgData[p + 2]);
            }
          }
          const gx = cx * span + sx;
          const gy = cy * span + sy;
          green[gy * gridW + gx] = Math.round((255 * sum) / (pps * pps));
          dark[gy * gridW + gx] = Math.round((255 * sumDark) / (pps * pps));
        }
      }

      // Export stitched texture to Blob
      const textureBlob = await canvasBlob(chunkCanvas, 'image/jpeg', 0.85);
      textures[`${cx}_${cy}`] = textureBlob;

      finishedChunks++;
      onProgress(
        `Downloading satellite imagery (${finishedChunks}/${totalChunks})...`,
        40 + 35 * (finishedChunks / totalChunks),
      );
    }
  }

  if (missingImagery) warnings.push(`${missingImagery} satellite image tiles`);

  // 3. Forest mask: land cover says where, imagery says how dense
  onProgress('Mapping tree cover...', 75);
  const cover = await coverJob;
  signal?.throwIfAborted();
  if (!cover) warnings.push('the tree-cover map (trees are placed by color instead)');
  const forest = forestMask({ manifest: grid, heights, green, dark, cover });

  const forestCanvas = document.createElement('canvas');
  forestCanvas.width = gridW;
  forestCanvas.height = gridH;
  const forestCtx = context2d(forestCanvas);
  const forestImgData = forestCtx.createImageData(gridW, gridH);
  for (let i = 0; i < forest.length; i++) {
    const val = forest[i];
    const idx = i * 4;
    forestImgData.data[idx] = val;
    forestImgData.data[idx + 1] = val;
    forestImgData.data[idx + 2] = val;
    forestImgData.data[idx + 3] = 255;
  }
  forestCtx.putImageData(forestImgData, 0, 0);
  const forestBlob = await canvasBlob(forestCanvas, 'image/png');

  // 4. Download OpenStreetMap features (Overpass API)
  onProgress('Fetching OpenStreetMap features...', 80);
  let osmData: OsmData | null = null;

  const query = `
    [out:json][timeout:45];
    (
      ${roadQuery(`${bbox.south},${bbox.west},${bbox.north},${bbox.east}`)}
      way["building"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});
      way["waterway"~"^(river|stream)$"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});
      node["natural"~"^(peak|volcano)$"]["name"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});
      node["place"~"^(city|town|village|hamlet)$"]["name"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});
      node["tourism"="viewpoint"]["name"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});
      node["waterway"="waterfall"]["name"](${bbox.south},${bbox.west},${bbox.north},${bbox.east});
    );
    out geom tags;
  `;

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        signal,
        body: 'data=' + encodeURIComponent(query),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const osmJson: { elements: OverpassElement[] } = await res.json();

      const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
      const rawRoads: Road[] = [];
      const rawWaterways: Waterway[] = [];
      const buildings: Building[] = [];
      const places: RankedPlace[] = [];

      for (const el of osmJson.elements) {
        if (el.type === 'node' && el.tags?.name) {
          places.push(toPlace(el));
          continue;
        }
        if (el.type !== 'way' || !el.geometry) continue;
        const tags: OsmTags = el.tags ?? {};
        const pts = el.geometry.map((g): LonLat => [r6(g.lon), r6(g.lat)]);
        if (tags.building) {
          if (pts.length < 4) continue;
          const levels = Number(tags['building:levels']) || 0;
          buildings.push({ pts, levels, kind: tags.building });
        } else if (tags.highway) {
          if (tags.tunnel || tags.covered === 'yes') continue;
          if (pts.length < 2) continue;
          rawRoads.push(roadFromTags({ ...tags, highway: tags.highway }, pts));
        } else if (tags.waterway) {
          if (pts.length < 2) continue;
          rawWaterways.push({ name: tags.name || '', type: tags.waterway, pts });
        }
      }

      const roads = chainWays(rawRoads, ROAD_PROPS);
      const waterways = chainWays(rawWaterways, ['name', 'type']);
      places.sort((a, b) => b.rank - a.rank);
      osmData = { roads, buildings, waterways, places: places.slice(0, 40) };
      break; // Success!
    } catch (err) {
      if (signal?.aborted) throw err;
      console.warn(`Overpass endpoint failed: ${endpoint}`, err);
    }
  }
  if (!osmData) {
    warnings.push('roads, buildings and place names');
    osmData = { roads: [], buildings: [], waterways: [], places: [] };
  }

  // 5. Save Scene
  signal?.throwIfAborted();
  onProgress('Saving scene to local database...', 95);
  const sceneId = 'scene_' + Date.now();
  const manifest: Manifest = {
    bbox,
    elevZoom: ELEV_ZOOM,
    tileX0: x0,
    tileY0: y0,
    cols,
    rows,
    gridW,
    gridH,
    tileSize: TILE,
    chunkTiles: CHUNK_TILES,
    chunkSpan: TILE * CHUNK_TILES,
    chunks: chunkList,
    metersPerPx,
    mercPerPx,
    latCenter,
    k,
    heightOffset: HEIGHT_OFFSET,
    heightScale: HEIGHT_SCALE,
    heightMin: min,
    heightMax: max,
    attribution:
      'Elevation: AWS Terrain Tiles. Imagery: Esri. Tree cover: ESA WorldCover 2021. Human layers: OpenStreetMap.',
  };

  const scene: SceneData = {
    id: sceneId,
    name,
    bbox,
    manifest,
    heights: encodedHeights.buffer,
    forest: forestBlob,
    osm: osmData,
    textures,
    createdAt: Date.now(),
  };

  await db.saveScene(scene);
  onProgress('Scene successfully generated!', 100);
  return { id: sceneId, warnings };
}

// OSM node -> named place. Rank decides which survive the per-scene limit:
// towns and waterfalls first, then peaks by elevation.
type RankedPlace = OsmPlace & { rank: number };

function toPlace({ lon, lat, tags = {} }: OverpassElement): RankedPlace {
  const name = tags['name:en'] || tags.name || '';
  if (tags.place) {
    const ranks: Record<string, number | undefined> = { city: 1e5, town: 9e4, village: 4500, hamlet: 800 };
    const rank = ranks[tags.place] ?? 0;
    return { name, kind: 'village', lon, lat, rank };
  }
  if (tags.waterway) return { name, kind: 'waterfall', lon, lat, rank: 8e4 };
  if (tags.tourism) return { name, kind: 'viewpoint', lon, lat, rank: 2500 };
  return { name, kind: 'peak', lon, lat, rank: parseFloat(tags.ele ?? '') || 1000 };
}
