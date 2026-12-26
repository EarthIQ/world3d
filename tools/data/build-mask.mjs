// Rebuilds public/data/forest.png from the already-stitched chunk imagery plus
// ESA WorldCover land cover (see src/data/forest-cover.js).
// Lets the canopy classifier be tuned without re-running the full pipeline.
// Run: node tools/data/build-mask.mjs

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { greenness, darkness, fetchLandCover, forestMask } from '../../src/data/forest-cover.js';

const ROOT = path.join(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'public/data');

const manifest = JSON.parse(await readFile(path.join(OUT, 'manifest.json'), 'utf8'));
const { gridW, gridH, chunkSpan, heightOffset, heightScale } = manifest;

const enc = new Uint16Array((await readFile(path.join(OUT, 'heights.bin'))).buffer);
const heights = new Float32Array(enc.length);
for (let i = 0; i < enc.length; i++) heights[i] = enc[i] * heightScale + heightOffset;

const green = new Uint8Array(gridW * gridH);
const dark = new Uint8Array(gridW * gridH);

for (const chunk of manifest.chunks) {
  const file = path.join(OUT, 'tex', `${chunk.cx}_${chunk.cy}.jpg`);
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const size = info.width;
  const pps = size / chunkSpan;
  for (let sy = 0; sy < chunkSpan; sy++) {
    for (let sx = 0; sx < chunkSpan; sx++) {
      let sum = 0;
      let sumDark = 0;
      for (let j = 0; j < pps; j++) {
        for (let i = 0; i < pps; i++) {
          const p = ((sy * pps + j) * size + sx * pps + i) * 3;
          const s = greenness(data[p], data[p + 1], data[p + 2]);
          sum += s;
          sumDark += s * darkness(data[p], data[p + 1], data[p + 2]);
        }
      }
      const i = (chunk.cy * chunkSpan + sy) * gridW + chunk.cx * chunkSpan + sx;
      green[i] = Math.round((255 * sum) / (pps * pps));
      dark[i] = Math.round((255 * sumDark) / (pps * pps));
    }
  }
  process.stdout.write(`\r  chunk ${chunk.cx}_${chunk.cy}  `);
}
process.stdout.write('\n');

const cover = await fetchLandCover(manifest, async (res) => {
  const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
  return { data, ...info };
});
const forest = forestMask({ manifest, heights, green, dark, cover });

let forested = 0;
for (const v of forest) if (v > 64) forested++;
console.log(`Forest cover (density > 25%): ${((forested / forest.length) * 100).toFixed(1)}% of area`);
await sharp(Buffer.from(forest.buffer), { raw: { width: gridW, height: gridH, channels: 1 } })
  .png({ compressionLevel: 9 })
  .toFile(path.join(OUT, 'forest.png'));
console.log('Wrote forest.png');
