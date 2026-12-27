import * as THREE from 'three';
import { installAtmosphere } from '../scene/atmosphere.ts';
import { Sky } from '../scene/sky.ts';
import { Terrain } from '../scene/terrain.ts';
import { Forest } from '../scene/trees.ts';
import { Lighting } from '../scene/lighting.ts';
import { Weather } from '../scene/weather.ts';
import { Wildlife } from '../scene/wildlife.ts';
import { Village } from '../scene/village.ts';
import { settings, setSetting, onSettingsChange, fmtSpeed, IS_TOUCH } from '../shared/settings.ts';
import { byId } from '../shared/dom.ts';
import { errorMessage } from '../shared/error-message.ts';
import { showToast } from '../shared/toast.ts';
import { Ambience } from './audio.ts';
import { ExploreControls, type Angles } from './controls.ts';
import { disposeNode } from './dispose.ts';
import { hudText } from './hud.ts';
import { Labels } from './labels.ts';
import { SceneMap } from './map2d.ts';
import { Panel, type PanelTab } from './panel.ts';
import { savePhoto } from './photo.ts';
import { Recorder } from './recorder.ts';
import { VideoDialog } from './video-dialog.ts';
import { buildPlaces, viewFor, savedViews, type Place, type SavedView } from './places.ts';
import { setupTouch } from './touch.ts';

// The 3D view: loads a scene, runs the frame loop, and turns keys, buttons and
// panel actions into changes in the world.

installAtmosphere();

const dashboard = byId('dashboard');
const overlay = byId('overlay');
const overlayTitle = byId('overlay-title');
const status = byId('status');
const startBtn = byId('start');
const hud = byId('hud');
const hint = byId('hint');
const backToMenuBtn = byId('back-to-menu');
const minimap = byId<HTMLCanvasElement>('minimap');

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

// Everything that belongs to the loaded scene
interface World {
  id: string;
  terrain: Terrain;
  forest: Forest;
  weather: Weather;
  wildlife: Wildlife;
  village: Village;
  lighting: Lighting;
  controls: ExploreControls;
  sceneMap: SceneMap;
  labels: Labels;
  landmarks: Place[]; // fixed places of the scene
  places: Place[]; // landmarks + the user's saved views
}

// Created once by initViewer()
let renderer: THREE.WebGLRenderer;
let scene: THREE.Scene;
let camera: THREE.PerspectiveCamera;
let sky: Sky;
let ambience: Ambience;
let panel: Panel;
let recorder: Recorder;
let videoDialog: VideoDialog;

let world: World | null = null;
let lastFrame = 0; // timestamp of the previous frame, ms
let activeSceneId: string | null = null;
let ready = false;
let usedFallback = false;
let lockEverWorked = false;
let hudTimer = 0;
let loadToken = 0; // bumped on enter/exit so a stale load can tell it was abandoned
let onExit: () => void; // called after returning to the dashboard

export function initViewer(onClosed: () => void) {
  onExit = onClosed;
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.6;
  document.body.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xcfdcec, 9000, 80000);

  camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 2, 400000);

  sky = new Sky();
  sky.scale.setScalar(450000);
  scene.add(sky);

  ambience = new Ambience();

  panel = new Panel({
    getScene: () => {
      if (!world) throw new Error('No scene is open');
      return { id: world.id, map: world.sceneMap, camera, controls: world.controls, places: world.places };
    },
    goTo: goToPlace,
    goToPoint,
    saveView,
    viewsChanged: refreshPlaces,
    closed: startExploring,
  });
  videoDialog = new VideoDialog();
  recorder = new Recorder({
    onChange: showRecordState,
    onDone: (video) => {
      setPlaying(false);
      document.exitPointerLock?.();
      videoDialog.open(video, overlayTitle.textContent);
    },
  });
  setupTouch(byId('touch'), () => world?.controls);
  document.body.classList.toggle('touch', IS_TOUCH);
  onSettingsChange(applySettings);
  applySettings();
  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const action = target.closest<HTMLElement>('[data-action]')?.dataset.action;
    if (!action) return;
    target.blur(); // or Space would press the button again instead of flying up
    runAction(action);
  });

  backToMenuBtn.addEventListener('click', closeScene);

  // Resize listener
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // A hidden tab draws no frames, so leave that time out of the video
  document.addEventListener('visibilitychange', () => {
    recorder.setPaused(document.hidden || !document.body.classList.contains('playing'));
  });
  window.addEventListener('beforeunload', (e) => {
    if (recorder.active || !videoDialog.saved) e.preventDefault();
  });

  listenForInput();
}

// --- Opening and closing a scene ---

export async function openScene(sceneId: string, sceneName: string) {
  const token = ++loadToken;
  activeSceneId = sceneId;
  dashboard.classList.add('hidden');
  overlay.classList.remove('hidden');
  overlayTitle.textContent = sceneName;
  status.textContent = 'Loading terrain…';
  status.classList.remove('error');
  byId('overlay-actions').hidden = true;
  startBtn.textContent = 'Loading…';
  startBtn.classList.add('disabled');
  backToMenuBtn.style.display = 'block';

  try {
    // Reset previous Three.js objects
    clearScene();

    const terrain = await Terrain.load((done, total) => {
      if (token === loadToken) status.textContent = `Loading terrain… ${done}/${total}`;
    }, sceneId);
    if (token !== loadToken) {
      // the user went back while this was loading
      disposeNode(terrain.group);
      return;
    }
    scene.add(terrain.group);

    status.textContent = 'Growing the forest…';
    await new Promise((r) => setTimeout(r));
    if (token !== loadToken) return;

    const forest = new Forest(scene, terrain);
    const weather = new Weather(scene, terrain);
    const wildlife = new Wildlife(scene, terrain);
    const village = new Village(scene, terrain);
    await village.loading; // it clears trees off roads and roofs before any are grown
    if (token !== loadToken) return;

    const lighting = new Lighting({ renderer, scene, sky, terrain, forest });
    lighting.weather = weather;
    lighting.village = village;

    const sceneMap = new SceneMap(terrain);
    const labels = new Labels(byId('labels'), terrain);
    const landmarks = buildPlaces(terrain);

    const controls = new ExploreControls(camera, renderer.domElement, terrain);
    controls.dragLook = freePointer();
    controls.onModeChange = (mode) => {
      showToast(mode === 'walk' ? 'Walking — you are at eye height on the ground' : 'Flying');
      updateHint();
    };

    world = {
      id: sceneId,
      terrain,
      forest,
      weather,
      wildlife,
      village,
      lighting,
      controls,
      sceneMap,
      labels,
      landmarks,
      places: landmarks,
    };
    refreshPlaces();
    applySettings();

    // Open on the scene's headline view, its highest peak
    const first =
      landmarks.find((p) => p.kind === 'high') ??
      landmarks.reduce((a, b) => (b.kind === 'peak' && (a.kind !== 'peak' || b.pos.y > a.pos.y) ? b : a));
    const spawn = viewFor(first, terrain);
    camera.position.copy(spawn.pos);
    controls.lookAt(spawn.look);

    forest.prewarm(camera);

    ready = true;
    status.textContent = 'Real elevation data & satellite imagery — true to scale';
    startBtn.textContent = 'Click to explore';
    startBtn.classList.remove('disabled');
    byId('overlay-actions').hidden = false;

    lastFrame = performance.now();
    renderer.setAnimationLoop(tickFrame);
  } catch (err) {
    if (token !== loadToken) return;
    status.textContent = `Failed to load terrain data: ${errorMessage(err)}`;
    status.classList.add('error');
    console.error(err);
  }
}

function closeScene() {
  loadToken++;
  recorder.stop();
  document.exitPointerLock?.();
  renderer.setAnimationLoop(null);
  panel.hide();

  clearScene();
  ambience.stop();

  backToMenuBtn.style.display = 'none';
  overlay.classList.add('hidden');
  document.body.classList.remove('playing');
  dashboard.classList.remove('hidden');

  onExit();
}

function clearScene() {
  ready = false;

  // Dispose all scene children except Sky
  const toRemove: THREE.Object3D[] = [];
  scene.children.forEach((child) => {
    if (child !== sky) toRemove.push(child);
  });
  toRemove.forEach((child) => {
    scene.remove(child);
    disposeNode(child);
  });

  world?.controls.dispose();
  world?.labels.setPlaces([]);
  world = null;
}

// --- Playing, pausing and actions ---

function updateHint() {
  if (!world) return;
  const { controls } = world;
  const look = freePointer() ? 'Drag to look' : 'Mouse to look';
  const mode = controls.mode === 'fly' ? 'Space/C up/down · scroll speed · F walk' : 'Shift run · F fly';
  hint.textContent = `${look} · WASD move · ${mode} · G map & places · Esc all controls`;
  document.querySelector('#toolbar [data-action="mode"]')!.textContent = controls.mode === 'fly' ? 'Walk' : 'Fly';
}

// True when the mouse is not captured: touch screens, the "Drag to look"
// setting, or browsers that refuse pointer lock.
function freePointer() {
  return IS_TOUCH || settings.dragLook || usedFallback;
}

function setPlaying(playing: boolean) {
  document.body.classList.toggle('playing', playing);
  document.body.classList.toggle('free-pointer', freePointer());
  world?.controls.setEnabled(playing);
  recorder.setPaused(!playing);
  overlay.classList.toggle('hidden', playing || panel.isOpen || !activeSceneId);
  if (!playing && ready) {
    status.textContent = 'Paused';
    startBtn.textContent = IS_TOUCH ? 'Tap to resume' : 'Click to resume';
  }
  updateHint();
}

function enableFallbackLook() {
  if (usedFallback || !world) return;
  usedFallback = true;
  world.controls.dragLook = true;
  setPlaying(true);
  showToast('Mouse capture unavailable — hold and drag to look around', 4200);
}

function startExploring() {
  if (!ready || videoDialog.isOpen) return;
  ambience.start();
  if (freePointer()) {
    setPlaying(true);
    return;
  }
  // Browsers refuse to re-capture the mouse for a moment after Esc
  const refused = () => {
    if (!lockEverWorked) {
      enableFallbackLook();
      return;
    }
    setPlaying(false);
    status.textContent = 'One moment… click again';
  };
  let request: Promise<void>;
  try {
    request = renderer.domElement.requestPointerLock();
  } catch {
    refused();
    return;
  }
  Promise.resolve(request).catch(refused);
}

function openPanel(tab: PanelTab) {
  if (!ready) return;
  panel.open(tab);
  setPlaying(false);
  document.exitPointerLock?.();
}

// Everything a button or a key can trigger.
function runAction(action: string) {
  if (!ready || !world) return;
  const { controls, lighting, weather } = world;
  switch (action) {
    case 'map':
    case 'settings':
      openPanel(action);
      break;
    case 'pause':
      setPlaying(false);
      break;
    case 'mode':
      controls.toggleMode();
      break;
    case 'light':
      showToast(lighting.cycle());
      break;
    case 'weather':
      showToast(weather.cycle());
      break;
    case 'sound':
      showToast(ambience.toggleMute() ? 'Sound off' : 'Sound on');
      break;
    case 'photo':
      takePhoto();
      break;
    case 'record':
      toggleRecording();
      break;
    case 'save':
      saveView();
      break;
    case 'labels':
      setSetting('showLabels', !settings.showLabels);
      document.querySelector<HTMLInputElement>('[data-setting="showLabels"]')!.checked = settings.showLabels;
      showToast(settings.showLabels ? 'Place names on' : 'Place names off');
      break;
    case 'faster':
    case 'slower':
      controls.changeSpeed(action === 'faster');
      showToast(`Fly speed ${fmtSpeed(controls.flySpeed)}`, 1200);
      break;
  }
}

function applySettings() {
  const ratio = { low: 0.6, medium: 1, high: 2 }[settings.quality] ?? 2;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, ratio));
  camera.fov = settings.fov;
  camera.updateProjectionMatrix();
  ambience.setVolume(settings.volume);
  document.body.classList.toggle('no-minimap', !settings.showMinimap);
  document.body.classList.toggle('no-labels', !settings.showLabels);
  if (world) {
    world.forest.group.visible = settings.showTrees;
    world.controls.dragLook = freePointer();
  }
}

function listenForInput() {
  overlay.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('[data-action]')) startExploring();
  });

  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === renderer.domElement;
    if (locked) lockEverWorked = true;
    if (locked && !ready) {
      document.exitPointerLock();
      return;
    }
    // losing the lock only pauses when the lock was what we were playing with
    if (locked || !freePointer()) setPlaying(locked);
  });
  document.addEventListener('pointerlockerror', () => {
    if (!lockEverWorked) enableFallbackLook();
    else if (!panel.isOpen) setPlaying(false);
  });

  window.addEventListener('keydown', (e) => {
    if (!ready || !world || videoDialog.isOpen) return;
    if (e.code === 'Escape') {
      if (panel.isOpen) {
        panel.hide();
        setPlaying(false); // the browser won't re-capture the mouse from Esc
      } else if (freePointer()) setPlaying(false);
      else document.exitPointerLock();
      return;
    }
    // leave browser shortcuts and form fields alone
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || (e.target as Element).closest?.('input, select')) return;
    if (panel.isOpen) {
      if (e.code === 'KeyG' || e.code === 'KeyO') {
        const tab = e.code === 'KeyG' ? 'map' : 'settings';
        if (panel.tab === tab) panel.close();
        else panel.open(tab);
      }
      return;
    }
    const actions: Record<string, string | undefined> = {
      KeyL: 'light',
      KeyR: 'weather',
      KeyM: 'sound',
      KeyG: 'map',
      KeyO: 'settings',
      KeyP: 'photo',
      KeyV: 'record',
      KeyB: 'save',
      KeyT: 'labels',
    };
    const action = actions[e.code];
    if (action) runAction(action);
    const n = e.code.match(/^Digit([1-5])$/);
    if (n) showToast(world.lighting.set(Number(n[1]) - 1));
  });
}

// --- Places, saved views, photos ---

function refreshPlaces() {
  if (!world) return;
  const saved = savedViews.list(world.id).map((v): Place => ({
    name: v.name,
    kind: 'saved',
    saved: v.id,
    angles: { yaw: v.yaw, pitch: v.pitch },
    pos: new THREE.Vector3(v.x, v.y, v.z),
  }));
  world.places = [...saved, ...world.landmarks];
  world.labels.setPlaces(world.landmarks);
}

function moveCamera({ controls, forest }: World, pos: THREE.Vector3, angles: Angles) {
  controls.flyTo(pos, angles);
  if (REDUCED_MOTION.matches) {
    controls.skipFlight();
    controls.update(0);
    forest.prewarm(camera);
  }
  panel.hide();
  startExploring();
}

function goToPlace(place: Place) {
  if (!world) return;
  if (place.saved) {
    moveCamera(world, place.pos, place.angles);
  } else {
    const { pos, look } = viewFor(place, world.terrain);
    moveCamera(world, pos, world.controls.anglesTo(pos, look));
  }
  showToast(place.name);
}

// Arrive above a clicked map point, still facing the same way.
function goToPoint(x: number, z: number) {
  if (!world) return;
  const { terrain, controls } = world;
  const pos = new THREE.Vector3(x, 0, z);
  terrain.clampToBounds(pos);
  pos.y = terrain.heightAt(pos.x, pos.z) + 150;
  moveCamera(world, pos, { yaw: controls.yaw, pitch: -0.15 });
}

function saveView() {
  if (!world) return;
  const { id, controls } = world;
  const views = savedViews.list(id);
  const taken = new Set(views.map((v) => v.name));
  let n = 1;
  while (taken.has(`View ${n}`)) n++;
  const { x, y, z } = camera.position;
  const view: SavedView = {
    id: crypto.randomUUID?.() ?? String(Date.now()),
    name: `View ${n}`,
    x,
    y,
    z,
    yaw: controls.yaw,
    pitch: controls.pitch,
  };
  if (!savedViews.save(id, [view, ...views])) {
    showToast('Could not save: this browser is blocking local storage', 4000);
    return;
  }
  refreshPlaces();
  showToast(`Saved as "${view.name}". Find it under Map & places.`);
}

function takePhoto() {
  renderer.render(scene, camera);
  savePhoto(renderer.domElement, overlayTitle.textContent);
}

function toggleRecording() {
  if (recorder.active) {
    recorder.stop();
    return;
  }
  ambience.start(); // sound only exists after the first click or key press
  renderer.render(scene, camera);
  recorder.start(renderer.domElement, ambience.stream());
  if (!recorder.active) return;
  showToast(IS_TOUCH ? 'Recording. Tap Stop recording to finish' : 'Recording. Press V to stop');
  if (!document.body.classList.contains('playing')) {
    recorder.setPaused(true); // until the pause screen is gone
    startExploring();
  }
}

function showRecordState() {
  for (const btn of document.querySelectorAll('[data-action="record"]')) {
    btn.textContent = recorder.active ? 'Stop recording' : 'Record video';
  }
}

// --- Frame loop ---

function tickFrame(now: number) {
  if (!ready || !world) return;
  const dt = Math.min(Math.max(now - lastFrame, 0) / 1000, 0.1);
  lastFrame = now;
  tick(world, dt);
}

function tick(current: World, dt: number) {
  const { terrain, forest, weather, wildlife, village, lighting, controls, labels } = current;
  const prev = hudTimer <= 0 ? camera.position.clone() : null;
  controls.update(dt);
  weather.update(dt, camera);
  lighting.update(dt);
  forest.update(camera, dt);
  const storm = weather.mod.rain > 0.4 || weather.mod.snowFall > 0.4;
  wildlife.update(dt, lighting.night, storm);
  village.update(dt, lighting.night, weather.mod.snow);
  renderer.render(scene, camera);
  recorder.frame(renderer.domElement);
  if (settings.showLabels) labels.update(camera);

  hudTimer -= dt;
  if (hudTimer <= 0) {
    hudTimer = 0.15;
    const aglNum = camera.position.y - terrain.heightAt(camera.position.x, camera.position.z);
    hud.textContent = hudText({ controls, camera, aboveGround: aglNum, lighting, weather });
    if (document.body.classList.contains('playing')) {
      if (settings.showLabels) labels.refresh(camera);
      if (settings.showMinimap) current.sceneMap.drawMini(minimap, camera, controls.yaw, aglNum, current.places);
    }
    const speed = prev ? prev.distanceTo(camera.position) / Math.max(dt, 1e-4) : 0;
    ambience.update(aglNum, speed, {
      night: lighting.night,
      rain: weather.mod.rain,
      snow: weather.mod.snow,
      forest: terrain.forestAt(camera.position.x, camera.position.z),
      windAud: weather.mod.windAud,
    });
  }
}

export type AppHandle = World & {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
};

// tools/inspect/verify.ts drives the app through this handle.
if (import.meta.env.DEV) {
  Object.defineProperty(window, '__app', {
    get: () => ({ renderer, scene, camera, ...world }),
  });
}
