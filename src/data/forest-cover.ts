import type { HeightGrid } from './types.ts';

// Tree density for the forest mask, from two sources that cover for each other:
//   · ESA WorldCover 2021 (10 m land-cover map) knows WHERE forest is. Color
//     alone cannot tell trees from crops, lawns or green water.
//   · the satellite imagery (~4 m) knows HOW DENSE it is, and shows scattered
//     trees too small for the land-cover map.

// density = always + dense * (green) + scattered * (dark green), per class.
// Meadows and crops are bright green, tree crowns dark green, so outside mapped
// forest only dark green counts.
interface CoverClass {
  always: number;
  dense: number;
  scattered: number;
}

const CLASSES: Record<number, CoverClass | undefined> = {
  10: { always: 0.5, dense: 0.5, scattered: 0 }, // tree cover
  20: { always: 0, dense: 0, scattered: 0.35 }, // shrubland
  30: { always: 0, dense: 0, scattered: 0.35 }, // grassland
  40: { always: 0, dense: 0, scattered: 0.12 }, // cropland
  50: { always: 0, dense: 0, scattered: 0.35 }, // built-up
  60: { always: 0, dense: 0, scattered: 0.25 }, // bare or sparse
  90: { always: 0, dense: 0, scattered: 0.1 }, // herbaceous wetland
  95: { always: 0.6, dense: 0.4, scattered: 0 }, // mangroves
}; // water, snow, moss: no trees
const TREES = new Set([10, 95]);

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

// How much an imagery pixel looks like vegetation, 0..1. Canopy is olive green
// across a huge brightness range, so this goes by green dominance.
export function greenness(r: number, g: number, b: number) {
  let s = clamp01((g / (r + b + 1) - 0.555) * 14);
  if (b > g * 0.78) s *= Math.max(0, 1 - (b / g - 0.78) * 6); // water/blue shadow
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (lum < 7) s = 0; // void/black
  if (lum > 135) s *= Math.max(0, 1 - (lum - 135) / 35); // bright meadow/granite
  return s;
}

// 1 for tree-crown dark, 0 for meadow bright.
export function darkness(r: number, g: number, b: number) {
  return clamp01((85 - (0.299 * r + 0.587 * g + 0.114 * b)) / 30);
}

const lonOf = (m: HeightGrid, c: number) => ((m.tileX0 + c / m.tileSize) / 2 ** m.elevZoom) * 360 - 180;
const latOf = (m: HeightGrid, r: number) =>
  (Math.atan(Math.sinh(Math.PI * (1 - (2 * (m.tileY0 + r / m.tileSize)) / 2 ** m.elevZoom))) * 180) / Math.PI;

const COVER_URL = 'https://planetarycomputer.microsoft.com/api/data/v1/item/bbox/';
const PER_DEGREE = 12000; // native resolution
const BLOCK = 2000; // the server shrinks anything beyond 2048 px

// Pixels of a decoded PNG: class in the first channel, alpha in the last.
export interface DecodedImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  channels: number;
}

export interface LandCover {
  data: Uint8Array; // class numbers, w x h
  w: number;
  h: number;
  south: number;
  north: number;
}

// Land-cover classes over the whole height grid.
export async function fetchLandCover(
  m: HeightGrid,
  decode: (res: Response) => Promise<DecodedImage>,
  signal?: AbortSignal,
): Promise<LandCover> {
  const west = lonOf(m, 0),
    east = lonOf(m, m.gridW);
  const north = latOf(m, 0),
    south = latOf(m, m.gridH);
  const w = Math.ceil((east - west) * PER_DEGREE);
  const h = Math.ceil((north - south) * PER_DEGREE);
  const data = new Uint8Array(w * h);
  const lon = (x: number) => west + (x / w) * (east - west);
  const lat = (y: number) => north - (y / h) * (north - south);

  const loadBlock = async (x0: number, y0: number, bw: number, bh: number, file: string) => {
    const box = [lon(x0), lat(y0 + bh), lon(x0 + bw), lat(y0)].join(',');
    const res = await fetch(
      `${COVER_URL}${box}/${bw}x${bh}.png?collection=esa-worldcover&item=ESA_WorldCover_10m_2021_v200_${file}` +
        '&assets=map&asset_bidx=map%7C1&rescale=0,255&resampling=nearest',
      { signal },
    );
    if (res.status === 404) return; // no file: open ocean
    if (!res.ok) throw new Error(`Land cover: HTTP ${res.status}`);
    const img = await decode(res);
    if (img.width !== bw || img.height !== bh) throw new Error('Land cover: unexpected image size');
    for (let y = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++) {
        const p = (y * bw + x) * img.channels;
        if (img.data[p + img.channels - 1]) data[(y0 + y) * w + x0 + x] = img.data[p];
      }
    }
  };

  const jobs: Promise<void>[] = [];
  for (let y = 0; y < h; y += BLOCK) {
    for (let x = 0; x < w; x += BLOCK) {
      const bw = Math.min(BLOCK, w - x),
        bh = Math.min(BLOCK, h - y);
      // the map comes in 3x3 degree files named after their south-west corner
      for (let la = Math.floor(lat(y + bh) / 3) * 3; la < lat(y); la += 3) {
        for (let lo = Math.floor(lon(x) / 3) * 3; lo < lon(x + bw); lo += 3) {
          const file =
            `${la < 0 ? 'S' : 'N'}${String(Math.abs(la)).padStart(2, '0')}` +
            `${lo < 0 ? 'W' : 'E'}${String(Math.abs(lo)).padStart(3, '0')}`;
          jobs.push(loadBlock(x, y, bw, bh, file));
        }
      }
    }
  }
  await Promise.all(jobs);
  return { data, w, h, south, north };
}

// Combine everything into the 0..255 mask. green and dark are 0..255 per height
// sample (dark = greenness * darkness). Without land cover, color alone decides.
export function forestMask({
  manifest: m,
  heights,
  green,
  dark,
  cover,
}: {
  manifest: HeightGrid;
  heights: Float32Array;
  green: Uint8Array;
  dark: Uint8Array;
  cover: LandCover | null;
}) {
  const { gridW, gridH, metersPerPx } = m;
  const out = new Uint8Array(gridW * gridH);
  const smooth = (v: number) => v * v * (3 - 2 * v);
  for (let r = 0; r < gridH; r++) {
    const fy = cover ? ((cover.north - latOf(m, r + 0.5)) / (cover.north - cover.south)) * cover.h - 0.5 : 0;
    for (let c = 0; c < gridW; c++) {
      const i = r * gridW + c;
      let density = green[i] / 255;
      let treeShare = 0;
      if (cover) {
        // blend the four nearest classes so edges don't follow 10 m squares
        const fx = ((c + 0.5) / gridW) * cover.w - 0.5;
        const x0 = Math.floor(fx),
          y0 = Math.floor(fy);
        density = 0;
        for (let k = 0; k < 4; k++) {
          const x = x0 + (k & 1),
            y = y0 + (k >> 1);
          const weight = smooth(1 - Math.abs(fx - x)) * smooth(1 - Math.abs(fy - y));
          const id =
            cover.data[Math.min(cover.h - 1, Math.max(0, y)) * cover.w + Math.min(cover.w - 1, Math.max(0, x))];
          const cls = CLASSES[id];
          if (!cls) continue;
          density += weight * (cls.always + (cls.dense * green[i] + cls.scattered * dark[i]) / 255);
          if (TREES.has(id)) treeShare += weight;
        }
      }
      if (density <= 0) continue;

      // cliffs stay bare; mapped forest is trusted on steeper hillsides
      const cl = Math.max(c - 1, 0),
        cr = Math.min(c + 1, gridW - 1);
      const ru = Math.max(r - 1, 0),
        rd = Math.min(r + 1, gridH - 1);
      const dx = (heights[r * gridW + cr] - heights[r * gridW + cl]) / ((cr - cl) * metersPerPx);
      const dz = (heights[rd * gridW + c] - heights[ru * gridW + c]) / ((rd - ru) * metersPerPx);
      const slope = (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
      out[i] = Math.round(255 * Math.min(1, density) * clamp01((52 + 10 * treeShare - slope) / 14));
    }
  }
  return out;
}
