import type * as THREE from 'three';
import { byId } from '../shared/dom.ts';
import type { ExploreControls } from './controls.ts';
import type { SceneMap } from './map2d.ts';
import { KIND_LABEL, savedViews, type Place, type SavedView } from './places.ts';
import { settings, setSetting, fmtHeight, fmtDist, type Settings } from '../shared/settings.ts';

export type PanelTab = 'map' | 'settings';

interface OpenScene {
  id: string;
  map: SceneMap;
  camera: THREE.Camera;
  controls: ExploreControls;
  places: Place[];
}

interface PanelHooks {
  getScene(): OpenScene;
  goTo(place: Place): void;
  goToPoint(x: number, z: number): void;
  saveView(): void;
  viewsChanged(): void;
  closed(): void;
}

// The in-scene panel: "Map & places" and "Settings". Talks to the 3D side only
// through the hooks object, so it holds no Three.js state of its own.
export class Panel {
  hooks: PanelHooks;
  el = byId('panel');
  tab: PanelTab | null = null;
  hovered: Place | null = null;

  constructor(hooks: PanelHooks) {
    this.hooks = hooks;

    byId('panel-close').addEventListener('click', () => this.close());
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) this.close();
    });
    for (const btn of this.el.querySelectorAll<HTMLElement>('[data-tab]')) {
      btn.addEventListener('click', () => this.open(btn.dataset.tab as PanelTab));
    }
    byId<HTMLInputElement>('place-filter').addEventListener('input', () => this.renderList());
    byId('btn-save-view').addEventListener('click', () => {
      this.hooks.saveView();
      this.renderList();
    });
    this.setupMap();
    this.setupSettings();
  }

  get isOpen() {
    return this.tab !== null;
  }

  open(tab: PanelTab) {
    this.tab = tab;
    this.hovered = null;
    this.el.classList.remove('hidden');
    for (const btn of this.el.querySelectorAll<HTMLElement>('[data-tab]')) {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
    }
    byId('tab-map').hidden = tab !== 'map';
    byId('tab-settings').hidden = tab !== 'settings';
    if (tab === 'map') {
      byId<HTMLInputElement>('place-filter').value = '';
      this.renderList();
      this.fitMap();
    }
  }

  // Hide without resuming (leaving the scene, or a jump that resumes itself).
  hide() {
    this.tab = null;
    this.el.classList.add('hidden');
  }

  close() {
    this.hide();
    this.hooks.closed();
  }

  // ------------------------------------------------------------ map

  setupMap() {
    const canvas = byId<HTMLCanvasElement>('big-map');
    const tip = byId('map-tip');
    canvas.addEventListener('pointermove', (e) => {
      const s = this.hooks.getScene();
      const hit = s.map.pick(canvas, e, s.places);
      tip.textContent = hit.text;
      if (hit.place !== this.hovered) this.hover(hit.place);
    });
    canvas.addEventListener('pointerleave', () => {
      tip.textContent = 'Click anywhere to go there';
      this.hover(null);
    });
    canvas.addEventListener('click', (e) => {
      const s = this.hooks.getScene();
      const hit = s.map.pick(canvas, e, s.places);
      if (hit.place) this.hooks.goTo(hit.place);
      else this.hooks.goToPoint(hit.x, hit.z);
    });
    window.addEventListener('resize', () => {
      if (this.tab === 'map') this.fitMap();
    });
  }

  hover(place: Place | null) {
    this.hovered = place;
    this.drawMap();
  }

  // size the canvas to the scene's aspect ratio within the space available
  fitMap() {
    const { map } = this.hooks.getScene();
    const canvas = byId<HTMLCanvasElement>('big-map');
    const box = byId('big-map-box');
    const aspect = map.base.width / map.base.height;
    const w = Math.min(box.clientWidth, box.clientHeight * aspect);
    canvas.style.width = `${Math.floor(w)}px`;
    canvas.style.height = `${Math.floor(w / aspect)}px`;
    this.drawMap();
  }

  drawMap() {
    if (this.tab !== 'map') return;
    const s = this.hooks.getScene();
    s.map.drawLarge(byId<HTMLCanvasElement>('big-map'), s.camera, s.controls.yaw, s.places, this.hovered);
  }

  // ------------------------------------------------------------ places

  renderList() {
    const s = this.hooks.getScene();
    const query = byId<HTMLInputElement>('place-filter').value.trim().toLowerCase();
    const matches = s.places.filter((p) => p.name.toLowerCase().includes(query));
    const list = byId('place-list');
    list.replaceChildren(...matches.map((p) => this.placeRow(p, s)));
    if (!matches.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No places match that name.';
      list.append(li);
    }
    this.drawMap();
  }

  placeRow(place: Place, s: OpenScene) {
    const li = document.createElement('li');
    const go = document.createElement('button');
    go.className = 'place';
    const name = document.createElement('b');
    name.textContent = place.name;
    const meta = document.createElement('span');
    const d = Math.hypot(place.pos.x - s.camera.position.x, place.pos.z - s.camera.position.z);
    meta.textContent = `${KIND_LABEL[place.kind]} · ${fmtHeight(place.pos.y)} · ${fmtDist(d)} away`;
    go.append(name, meta);
    go.addEventListener('click', () => this.hooks.goTo(place));
    go.addEventListener('pointerenter', () => this.hover(place));
    go.addEventListener('pointerleave', () => this.hover(null));
    li.append(go);

    if (place.saved) {
      const views = () => savedViews.list(s.id);
      const action = (label: string, fn: (all: SavedView[]) => SavedView[] | null) => {
        const b = document.createElement('button');
        b.className = 'link';
        b.textContent = label;
        b.setAttribute('aria-label', `${label} ${place.name}`);
        b.addEventListener('click', () => {
          const next = fn(views());
          if (!next) return;
          savedViews.save(s.id, next);
          this.hooks.viewsChanged();
          this.renderList();
        });
        li.append(b);
      };
      action('Rename', (all) => {
        const next = prompt('Name this view', place.name)?.trim();
        return next ? all.map((v) => (v.id === place.saved ? { ...v, name: next } : v)) : null;
      });
      action('Delete', (all) => all.filter((v) => v.id !== place.saved));
    }
    return li;
  }

  // ------------------------------------------------------------ settings

  // Every control with data-setting maps straight onto a settings key.
  setupSettings() {
    for (const input of this.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-setting]')) {
      const key = input.dataset.setting as keyof Settings;
      const check = input instanceof HTMLInputElement && input.type === 'checkbox' ? input : null;
      const out = input.parentElement?.querySelector('output');
      const show = () => {
        if (!out) return;
        const v = Number(settings[key]);
        out.textContent = key === 'fov' ? `${v}°` : `${Math.round(v * 100)}%`;
      };
      if (check) check.checked = Boolean(settings[key]);
      else input.value = String(settings[key]);
      show();
      input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
        const value = check ? check.checked : input.type === 'range' ? Number(input.value) : input.value;
        setSetting(key, value as Settings[typeof key]);
        show();
      });
    }
  }
}
