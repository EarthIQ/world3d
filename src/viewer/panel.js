import { KIND_LABEL, savedViews } from './places.js';
import { settings, setSetting, fmtHeight, fmtDist } from '../shared/settings.js';

const $ = (id) => document.getElementById(id);

// The in-scene panel: "Map & places" and "Settings". Talks to the 3D side only
// through the hooks object, so it holds no Three.js state of its own.
//   hooks: { getScene() -> {id, map, camera, controls, places},
//            goTo(place), goToPoint(x, z), viewsChanged(), closed() }
export class Panel {
  constructor(hooks) {
    this.hooks = hooks;
    this.el = $('panel');
    this.tab = null;
    this.hovered = null;

    $('panel-close').addEventListener('click', () => this.close());
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.close(); });
    for (const btn of this.el.querySelectorAll('[data-tab]')) {
      btn.addEventListener('click', () => this.open(btn.dataset.tab));
    }
    $('place-filter').addEventListener('input', () => this.renderList());
    $('btn-save-view').addEventListener('click', () => {
      this.hooks.saveView();
      this.renderList();
    });
    this.setupMap();
    this.setupSettings();
  }

  get isOpen() { return this.tab !== null; }

  open(tab) {
    this.tab = tab;
    this.hovered = null;
    this.el.classList.remove('hidden');
    for (const btn of this.el.querySelectorAll('[data-tab]')) {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
    }
    $('tab-map').hidden = tab !== 'map';
    $('tab-settings').hidden = tab !== 'settings';
    if (tab === 'map') {
      $('place-filter').value = '';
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
    const canvas = $('big-map');
    const tip = $('map-tip');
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
    window.addEventListener('resize', () => { if (this.tab === 'map') this.fitMap(); });
  }

  hover(place) {
    this.hovered = place;
    this.drawMap();
  }

  // size the canvas to the scene's aspect ratio within the space available
  fitMap() {
    const { map } = this.hooks.getScene();
    const canvas = $('big-map');
    const box = $('big-map-box');
    const aspect = map.base.width / map.base.height;
    const w = Math.min(box.clientWidth, box.clientHeight * aspect);
    canvas.style.width = `${Math.floor(w)}px`;
    canvas.style.height = `${Math.floor(w / aspect)}px`;
    this.drawMap();
  }

  drawMap() {
    if (this.tab !== 'map') return;
    const s = this.hooks.getScene();
    s.map.drawLarge($('big-map'), s.camera, s.controls.yaw, s.places, this.hovered);
  }

  // ------------------------------------------------------------ places

  renderList() {
    const s = this.hooks.getScene();
    const query = $('place-filter').value.trim().toLowerCase();
    const matches = s.places.filter((p) => p.name.toLowerCase().includes(query));
    const list = $('place-list');
    list.replaceChildren(...matches.map((p) => this.placeRow(p, s)));
    if (!matches.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'No places match that name.';
      list.append(li);
    }
    this.drawMap();
  }

  placeRow(place, s) {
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
      const action = (label, fn) => {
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
        return next && all.map((v) => (v.id === place.saved ? { ...v, name: next } : v));
      });
      action('Delete', (all) => all.filter((v) => v.id !== place.saved));
    }
    return li;
  }

  // ------------------------------------------------------------ settings

  // Every control with data-setting maps straight onto a settings key.
  setupSettings() {
    for (const input of this.el.querySelectorAll('[data-setting]')) {
      const key = input.dataset.setting;
      const isCheck = input.type === 'checkbox';
      const out = input.parentElement.querySelector('output');
      const show = () => {
        if (!out) return;
        const v = settings[key];
        out.textContent = key === 'fov' ? `${v}°` : `${Math.round(v * 100)}%`;
      };
      if (isCheck) input.checked = settings[key];
      else input.value = settings[key];
      show();
      input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
        setSetting(key, isCheck ? input.checked : input.type === 'range' ? Number(input.value) : input.value);
        show();
      });
    }
  }
}
