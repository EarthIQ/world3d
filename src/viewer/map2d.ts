import type * as THREE from 'three';
import type { Chunk } from '../data/types.ts';
import type { Terrain } from '../scene/terrain.ts';
import { fmtHeight } from '../shared/settings.ts';
import { context2d } from '../shared/dom.ts';
import type { Place, PlaceKind } from './places.ts';

// 2D views of the loaded scene: a small north-up minimap and the large
// clickable map. Both draw from one base image stitched from the terrain's
// own satellite textures, so they need no network access.

const KIND_COLOR: Record<PlaceKind, string> = {
  peak: '#fbbf24',
  high: '#fbbf24',
  waterfall: '#38bdf8',
  river: '#38bdf8',
  low: '#38bdf8',
  viewpoint: '#f472b6',
  village: '#e2e8f0',
  saved: '#4ade80',
};

export class SceneMap {
  terrain: Terrain;
  base: HTMLCanvasElement;
  pxPerM: number;

  constructor(terrain: Terrain) {
    this.terrain = terrain;
    const { gridW, gridH, chunkSpan } = terrain.m;
    const scale = Math.min(1, 1600 / Math.max(gridW, gridH));
    const base = document.createElement('canvas');
    base.width = Math.round(gridW * scale);
    base.height = Math.round(gridH * scale);
    const ctx = context2d(base);
    for (const mesh of terrain.chunkMeshes) {
      const { cx, cy } = mesh.userData.chunk as Chunk;
      const s = chunkSpan * scale;
      ctx.drawImage(mesh.material.map!.image as CanvasImageSource, cx * s, cy * s, s + 1, s + 1);
    }
    this.base = base;
    this.pxPerM = base.width / (terrain.halfW * 2);
  }

  toMap(x: number, z: number): [number, number] {
    return [
      ((x + this.terrain.halfW) / (this.terrain.halfW * 2)) * this.base.width,
      ((z + this.terrain.halfH) / (this.terrain.halfH * 2)) * this.base.height,
    ];
  }

  drawMini(canvas: HTMLCanvasElement, camera: THREE.Camera, yaw: number, agl: number, places: Place[]) {
    const size = fitCanvas(canvas);
    const ctx = context2d(canvas);
    const radius = Math.min(4000, 700 + agl * 2); // see further from higher up
    const k = size.w / (radius * 2 * this.pxPerM);
    const [mx, my] = this.toMap(camera.position.x, camera.position.z);
    const mid = size.w / 2;

    ctx.fillStyle = '#0b0f16';
    ctx.fillRect(0, 0, size.w, size.h);
    ctx.save();
    ctx.translate(mid - mx * k, mid - my * k);
    ctx.scale(k, k);
    ctx.drawImage(this.base, 0, 0);
    ctx.restore();

    for (const p of places) {
      const [px, py] = this.toMap(p.pos.x, p.pos.z);
      dot(ctx, mid + (px - mx) * k, mid + (py - my) * k, 3 * size.dpr, KIND_COLOR[p.kind]);
    }
    arrow(ctx, mid, mid, yaw, size.dpr);
    ctx.fillStyle = '#fff';
    ctx.font = `600 ${11 * size.dpr}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 4 * size.dpr;
    ctx.fillText('N', mid, 14 * size.dpr);
    ctx.shadowBlur = 0;
  }

  drawLarge(canvas: HTMLCanvasElement, camera: THREE.Camera, yaw: number, places: Place[], hovered: Place | null) {
    const size = fitCanvas(canvas);
    const ctx = context2d(canvas);
    const k = size.w / this.base.width;
    ctx.drawImage(this.base, 0, 0, size.w, size.h);
    ctx.font = `600 ${11 * size.dpr}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 3 * size.dpr;
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';

    // names only where they fit; the hovered place always gets its label
    const taken: number[][] = [];
    const ordered = hovered ? [hovered, ...places.filter((p) => p !== hovered)] : places;
    for (const p of ordered) {
      const [x, y] = this.toMap(p.pos.x, p.pos.z).map((v) => v * k);
      dot(ctx, x, y, (p === hovered ? 6 : 4) * size.dpr, KIND_COLOR[p.kind]);
      const w = ctx.measureText(p.name).width;
      const h = 14 * size.dpr;
      const tx = Math.min(Math.max(x, w / 2 + 4), size.w - w / 2 - 4);
      const ty = y < h * 1.6 ? y + h * 1.2 : y - 8 * size.dpr;
      const box = [tx - w / 2, ty - h, tx + w / 2, ty];
      if (taken.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
      taken.push(box);
      ctx.strokeText(p.name, tx, ty);
      ctx.fillStyle = '#fff';
      ctx.fillText(p.name, tx, ty);
    }
    const [cx, cy] = this.toMap(camera.position.x, camera.position.z);
    arrow(ctx, cx * k, cy * k, yaw, size.dpr * 1.3);
  }

  // Mouse event on the large map -> world position and any place under it.
  pick(canvas: HTMLCanvasElement, e: MouseEvent, places: Place[]) {
    const r = canvas.getBoundingClientRect();
    const u = (e.clientX - r.left) / r.width;
    const v = (e.clientY - r.top) / r.height;
    const x = (u * 2 - 1) * this.terrain.halfW;
    const z = (v * 2 - 1) * this.terrain.halfH;
    const mPerPx = (this.terrain.halfW * 2) / r.width;
    let place: Place | null = null;
    let best = 12 * mPerPx;
    for (const p of places) {
      const d = Math.hypot(p.pos.x - x, p.pos.z - z);
      if (d < best) {
        best = d;
        place = p;
      }
    }
    const y = this.terrain.heightAt(x, z);
    return { x, y, z, place, text: place ? `${place.name} · ${fmtHeight(place.pos.y)}` : `Ground ${fmtHeight(y)}` };
  }
}

function fitCanvas(canvas: HTMLCanvasElement) {
  const dpr = Math.min(window.devicePixelRatio, 2);
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w, h, dpr };
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.save();
  ctx.lineWidth = r * 0.4;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.stroke();
  ctx.restore();
}

function arrow(ctx: CanvasRenderingContext2D, x: number, y: number, yaw: number, s: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-yaw); // yaw 0 faces north, positive turns left
  ctx.beginPath();
  ctx.moveTo(0, -10 * s);
  ctx.lineTo(7 * s, 8 * s);
  ctx.lineTo(0, 4 * s);
  ctx.lineTo(-7 * s, 8 * s);
  ctx.closePath();
  ctx.fillStyle = '#3b82f6';
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2 * s;
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}
