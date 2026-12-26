import * as THREE from 'three';
import { lineOfSight } from './places.js';
import { fmtDist } from '../shared/settings.js';

const MAX_LABELS = 12;

// Floating names over nearby places, hidden when a ridge is in the way.
export class Labels {
  constructor(root, terrain) {
    this.root = root;
    this.terrain = terrain;
    this.items = [];
    this._v = new THREE.Vector3();
    root.replaceChildren();
  }

  setPlaces(places) {
    this.root.replaceChildren();
    this.items = places.map((p) => {
      const el = document.createElement('div');
      el.className = 'place-label';
      const name = document.createElement('b');
      name.textContent = p.name;
      const dist = document.createElement('span');
      el.append(name, dist);
      el.hidden = true;
      this.root.appendChild(el);
      return { el, dist, anchor: p.pos.clone().setY(p.pos.y + 30), visible: false };
    });
  }

  // a few times per second: decide which labels are visible
  refresh(camera) {
    const near = this.items
      .map((it) => ({ it, d: it.anchor.distanceTo(camera.position) }))
      .sort((a, b) => a.d - b.d);
    let shown = 0;
    for (const { it, d } of near) {
      it.visible = shown < MAX_LABELS && d > 120 && d < 25000 && lineOfSight(this.terrain, camera.position, it.anchor);
      if (it.visible) {
        shown++;
        it.dist.textContent = fmtDist(d);
      }
    }
  }

  // every frame: keep visible labels glued to their place
  update(camera) {
    camera.updateMatrixWorld();
    for (const it of this.items) {
      let show = it.visible;
      if (show) {
        const v = this._v.copy(it.anchor).project(camera);
        show = v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1;
        if (show) {
          const x = ((v.x + 1) / 2) * window.innerWidth;
          const y = ((1 - v.y) / 2) * window.innerHeight;
          it.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
        }
      }
      if (it.el.hidden === show) it.el.hidden = !show;
    }
  }
}
