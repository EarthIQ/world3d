// Headless check: load the app, exercise every control, screenshot key views.
import { chromium } from 'playwright';
import type { LonLat } from '../../src/data/types.ts';

const url = process.argv[2] ?? 'http://localhost:5173/';
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
// Small viewport: headless software rendering is slow, and the interaction
// tests need the animation loop to actually tick a few times per second.
const page = await browser.newPage({ viewport: { width: 800, height: 450 } });

const errors: string[] = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') =>
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);

// New headless Chrome only issues BeginFrames on demand, so the animation
// loop barely ticks on its own; throwaway screenshots pump frames through it.
const pump = async (ms: number) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) await page.screenshot({ caret: 'initial' });
};

const state = () =>
  page.evaluate(() => {
    const { camera, controls } = window.__app;
    return {
      pos: camera.position.toArray(),
      yaw: controls.yaw,
      pitch: controls.pitch,
      mode: controls.mode,
      flySpeed: controls.flySpeed,
      playing: document.body.classList.contains('playing'),
      overlayHidden: document.getElementById('overlay')!.classList.contains('hidden'),
    };
  });

await page.goto(url, { waitUntil: 'networkidle' });
await page.evaluate(seedTestScene);
await page.reload({ waitUntil: 'networkidle' });
await page.click('.scene-card .btn');
await page.waitForSelector('#start:not(.disabled)', { state: 'attached', timeout: 60000 });
await page.waitForTimeout(500);

// Lighten the raster load so software rendering ticks fast enough for the
// interaction tests (restored before the screenshot section).
await page.evaluate(() => {
  const { forest, village, weather } = window.__app;
  forest.group.visible = false;
  village.group.visible = false;
  weather.clouds.visible = false; // per-pixel FBM is heavy under SwiftShader
});

// 1. Click to start (headless usually has no pointer lock -> drag fallback engages)
await page.mouse.click(400, 225);
await page.waitForTimeout(400);
let s = await state();
check('click starts exploring', s.playing && s.overlayHidden);

// 2. Drag look changes view direction
const yaw0 = s.yaw;
await page.mouse.move(400, 225);
await page.mouse.down();
await page.mouse.move(560, 225, { steps: 10 });
await page.mouse.up();
s = await state();
check('drag to look', Math.abs(s.yaw - yaw0) > 0.05, `yaw ${yaw0.toFixed(2)} -> ${s.yaw.toFixed(2)}`);

// 3. W moves forward
let before = s.pos;
await page.keyboard.down('KeyW');
await pump(3000);
await page.keyboard.up('KeyW');
s = await state();
const dist = Math.hypot(s.pos[0] - before[0], s.pos[1] - before[1], s.pos[2] - before[2]);
check('W moves camera', dist > 20, `${dist.toFixed(0)} m`);

// 4. Space gains altitude
before = s.pos;
await page.keyboard.down('Space');
await pump(1800);
await page.keyboard.up('Space');
s = await state();
check('Space flies up', s.pos[1] - before[1] > 10, `+${(s.pos[1] - before[1]).toFixed(0)} m`);

// 5. Scroll changes fly speed (dispatched as a DOM event: CDP wheel input
// doesn't reach the page reliably in the slow headless shell)
const speed0 = s.flySpeed;
await page.evaluate(() =>
  window.__app.renderer.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true })),
);
s = await state();
check('scroll changes speed', s.flySpeed !== speed0, `${speed0.toFixed(0)} -> ${s.flySpeed.toFixed(0)} m/s`);

// 6. F toggles walk mode and drops to eye height
await page.keyboard.press('KeyF');
// pump frames until the exponential height smoothing settles at eye height
for (let i = 0; i < 20; i++) {
  await page.screenshot({ caret: 'initial' });
  const agl = await page.evaluate(() => {
    const { camera, terrain } = window.__app;
    return camera.position.y - terrain.heightAt(camera.position.x, camera.position.z);
  });
  if (Math.abs(agl - 1.7) < 0.4) break;
}
s = await state();
const agl = await page.evaluate(() => {
  const { camera, terrain } = window.__app;
  return camera.position.y - terrain.heightAt(camera.position.x, camera.position.z);
});
check(
  'F switches to walk at eye height',
  s.mode === 'walk' && Math.abs(agl - 1.7) < 0.5,
  `${agl.toFixed(1)} m above ground`,
);

// 7. Walking moves along the ground
before = s.pos;
await page.keyboard.down('ArrowUp'); // arrow keys as WASD alternates
await pump(4000);
await page.keyboard.up('ArrowUp');
s = await state();
const walked = Math.hypot(s.pos[0] - before[0], s.pos[2] - before[2]);
check('arrow keys walk', walked > 0.5, `${walked.toFixed(1)} m`);

// 8. F back to fly, Esc pauses, click resumes
await page.keyboard.press('KeyF');
await page.keyboard.press('Escape');
await page.waitForTimeout(200);
s = await state();
check('Esc opens menu', !s.playing && !s.overlayHidden);
await page.mouse.click(400, 225);
await page.waitForTimeout(300);
s = await state();
check('click resumes', s.playing && s.mode === 'fly');

// --- screenshots of known viewpoints ---
await page.evaluate(() => {
  document.getElementById('overlay')!.classList.add('hidden');
  const { forest, village, weather } = window.__app;
  forest.group.visible = true;
  village.group.visible = true;
  weather.clouds.visible = true;
});
for (const kind of ['high', 'low', 'village']) {
  await page.evaluate((wanted) => {
    const { camera, controls, terrain, places } = window.__app;
    const { pos } = places.find((p) => p.kind === wanted)!;
    camera.position.set(pos.x + 500, 0, pos.z + 500);
    terrain.clampToBounds(camera.position);
    camera.position.y = Math.max(terrain.heightAt(camera.position.x, camera.position.z), pos.y) + 150;
    controls.lookAt(pos);
  }, kind);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `shots/${kind}.png` });
}

console.log(results.join('\n'));
console.log(errors.length ? `\nCONSOLE ERRORS:\n${errors.join('\n')}` : '\nNo console errors.');
await browser.close();
process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);

// Runs in the page: saves a 7.8 km scene of made-up hills, with a forest, a road,
// a river and a village, so the test needs no downloads.
async function seedTestScene() {
  const path = '/src/data/db.ts'; // served by Vite, so resolved in the page
  const { db }: typeof import('../../src/data/db.ts') = await import(path);
  const size = 1024,
    tileX0 = 8538,
    tileY0 = 5828,
    metersPerPx = 6.64;
  const n = 2 ** 14;
  const lonLat = (x: number, y: number): LonLat => [
    ((tileX0 + x / 256) / n) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (tileY0 + y / 256)) / n))) * 180) / Math.PI,
  ];
  const [west, north] = lonLat(0, 0);
  const [east, south] = lonLat(size, size);
  const bbox = { west, east, south, north };

  const heights = new Uint16Array(size * size);
  const hill = (x: number, y: number, cx: number, cy: number, r: number, h: number) =>
    h * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / r ** 2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h =
        1200 +
        hill(x, y, 700, 300, 170, 1100) +
        hill(x, y, 250, 760, 200, 600) +
        15 * Math.sin(x / 37) * Math.cos(y / 29);
      heights[y * size + x] = (h + 1000) / 0.1;
    }
  }

  const paint = (w: number, type: string, draw: (ctx: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = w;
    draw(canvas.getContext('2d')!);
    return new Promise<Blob | null>((done) => canvas.toBlob(done, type));
  };
  const ground = await paint(256, 'image/jpeg', (ctx) => {
    ctx.fillStyle = '#66704f';
    ctx.fillRect(0, 0, 256, 256);
  });
  const forest = await paint(size, 'image/png', (ctx) => {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#b0b0b0';
    ctx.fillRect(100, 100, 300, 400);
  });

  const line = (y: number) => Array.from({ length: 30 }, (_, i) => lonLat(60 + i * 31, y + 12 * Math.sin(i / 3)));
  const house = (x: number, y: number) =>
    [
      [0, 0],
      [3, 0],
      [3, 2],
      [0, 2],
      [0, 0],
    ].map(([dx, dy]) => lonLat(x + dx, y + dy));
  const [lon, lat] = lonLat(520, 560);
  await db.saveScene({
    id: 'test',
    name: 'Test scene',
    bbox,
    createdAt: Date.now(),
    manifest: {
      bbox,
      elevZoom: 14,
      tileX0,
      tileY0,
      cols: 4,
      rows: 4,
      gridW: size,
      gridH: size,
      tileSize: 256,
      chunkTiles: 2,
      chunkSpan: 512,
      metersPerPx,
      heightOffset: -1000,
      heightScale: 0.1,
      heightMin: 1185,
      heightMax: 2315,
      chunks: [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ].map(([cx, cy]) => ({ cx, cy, step: 1 })),
    },
    heights: heights.buffer,
    forest,
    textures: { '0_0': ground, '1_0': ground, '0_1': ground }, // 1_1 is missing on purpose
    osm: {
      roads: [{ name: 'Test Road', type: 'secondary', pts: line(580) }],
      buildings: [520, 530, 540].map((x) => ({ pts: house(x, 565), levels: 2, kind: 'house' })),
      waterways: [{ name: 'Test River', type: 'river', pts: line(620) }],
      places: [{ name: 'Test Village', kind: 'village', lon, lat }],
    },
  });
}
