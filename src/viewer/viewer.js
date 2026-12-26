import * as THREE from 'three';
import { installAtmosphere } from '../scene/atmosphere.js';
import { Sky } from '../scene/sky.js';
import { Terrain } from '../scene/terrain.js';
import { Forest } from '../scene/trees.js';
import { Lighting } from '../scene/lighting.js';
import { Weather } from '../scene/weather.js';
import { Wildlife } from '../scene/wildlife.js';
import { Village } from '../scene/village.js';
import { settings, setSetting, onSettingsChange, fmtSpeed, IS_TOUCH } from '../shared/settings.js';
import { showToast } from '../shared/toast.js';
import { Ambience } from './audio.js';
import { ExploreControls } from './controls.js';
import { disposeNode } from './dispose.js';
import { hudText } from './hud.js';
import { Labels } from './labels.js';
import { SceneMap } from './map2d.js';
import { Panel } from './panel.js';
import { savePhoto } from './photo.js';
import { Recorder } from './recorder.js';
import { VideoDialog } from './video-dialog.js';
import { buildPlaces, viewFor, savedViews } from './places.js';
import { setupTouch } from './touch.js';

// The 3D view: loads a scene, runs the frame loop, and turns keys, buttons and
// panel actions into changes in the world.

installAtmosphere();

const dashboard = document.getElementById('dashboard');
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlay-title');
const status = document.getElementById('status');
const startBtn = document.getElementById('start');
const hud = document.getElementById('hud');
const hint = document.getElementById('hint');
const backToMenuBtn = document.getElementById('back-to-menu');
const minimap = document.getElementById('minimap');

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

let renderer, scene, camera, sky;
let terrain, forest, weather, wildlife, village, lighting, controls, ambience;
let sceneMap, labels, panel, recorder, videoDialog;
let landmarks = []; // fixed places of the loaded scene
let places = [];    // landmarks + the user's saved views
let lastFrame = 0;       // timestamp of the previous frame, ms
let activeSceneId = null;
let ready = false;
let usedFallback = false;
let lockEverWorked = false;
let hudTimer = 0;
let loadToken = 0;       // bumped on enter/exit so a stale load can tell it was abandoned
let onExit;              // called after returning to the dashboard

export function initViewer(onClosed) {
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
    getScene: () => ({ id: activeSceneId, map: sceneMap, camera, controls, places }),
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
  setupTouch(document.getElementById('touch'), () => controls);
  document.body.classList.toggle('touch', IS_TOUCH);
  onSettingsChange(applySettings);
  applySettings();
  document.addEventListener('click', (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    e.target.blur(); // or Space would press the button again instead of flying up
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

export async function openScene(sceneId, sceneName) {
  const token = ++loadToken;
  activeSceneId = sceneId;
  dashboard.classList.add('hidden');
  overlay.classList.remove('hidden');
  overlayTitle.textContent = sceneName;
  status.textContent = 'Loading terrain…';
  status.classList.remove('error');
  document.getElementById('overlay-actions').hidden = true;
  startBtn.textContent = 'Loading…';
  startBtn.classList.add('disabled');
  backToMenuBtn.style.display = 'block';

  try {
    // Reset previous Three.js objects
    clearScene();

    const loaded = await Terrain.load((done, total) => {
      if (token === loadToken) status.textContent = `Loading terrain… ${done}/${total}`;
    }, sceneId);
    if (token !== loadToken) { // the user went back while this was loading
      disposeNode(loaded.group);
      return;
    }
    terrain = loaded;
    scene.add(terrain.group);

    status.textContent = 'Growing the forest…';
    await new Promise((r) => setTimeout(r));
    if (token !== loadToken) return;

    forest = new Forest(scene, terrain);
    weather = new Weather(scene, terrain);
    wildlife = new Wildlife(scene, terrain);
    village = new Village(scene, terrain);
    await village.loading; // it clears trees off roads and roofs before any are grown
    if (token !== loadToken) return;
    
    lighting = new Lighting({ renderer, scene, sky, terrain, forest });
    lighting.weather = weather;
    lighting.village = village;

    controls = new ExploreControls(camera, renderer.domElement, terrain);
    controls.dragLook = freePointer();
    controls.onModeChange = (mode) => {
      showToast(mode === 'walk' ? 'Walking — you are at eye height on the ground' : 'Flying');
      updateHint();
    };

    sceneMap = new SceneMap(terrain);
    labels = new Labels(document.getElementById('labels'), terrain);
    landmarks = buildPlaces(terrain);
    refreshPlaces();
    applySettings();

    // Open on the scene's headline view, its highest peak
    const first = landmarks.find((p) => p.kind === 'high')
      ?? landmarks.reduce((a, b) => (b.kind === 'peak' && (a.kind !== 'peak' || b.pos.y > a.pos.y) ? b : a));
    const spawn = viewFor(first, terrain);
    camera.position.copy(spawn.pos);
    controls.lookAt(spawn.look);

    forest.prewarm(camera);

    ready = true;
    status.textContent = 'Real elevation data & satellite imagery — true to scale';
    startBtn.textContent = 'Click to explore';
    startBtn.classList.remove('disabled');
    document.getElementById('overlay-actions').hidden = false;

    lastFrame = performance.now();
    renderer.setAnimationLoop(tickFrame);

  } catch (err) {
    if (token !== loadToken) return;
    status.textContent = `Failed to load terrain data: ${err.message}`;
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
  const toRemove = [];
  scene.children.forEach((child) => {
    if (child !== sky) toRemove.push(child);
  });
  toRemove.forEach((child) => {
    scene.remove(child);
    disposeNode(child);
  });

  terrain = null;
  forest = null;
  weather = null;
  wildlife = null;
  village = null;
  lighting = null;
  controls?.dispose();
  controls = null;
  labels?.setPlaces([]);
  labels = null;
  sceneMap = null;
  landmarks = [];
  places = [];
}

// --- Playing, pausing and actions ---

function updateHint() {
  if (!controls) return;
  const look = freePointer() ? 'Drag to look' : 'Mouse to look';
  const mode = controls.mode === 'fly' ? 'Space/C up/down · scroll speed · F walk' : 'Shift run · F fly';
  hint.textContent = `${look} · WASD move · ${mode} · G map & places · Esc all controls`;
  document.querySelector('#toolbar [data-action="mode"]').textContent = controls.mode === 'fly' ? 'Walk' : 'Fly';
}

// True when the mouse is not captured: touch screens, the "Drag to look"
// setting, or browsers that refuse pointer lock.
function freePointer() {
  return IS_TOUCH || settings.dragLook || usedFallback;
}

function setPlaying(playing) {
  document.body.classList.toggle('playing', playing);
  document.body.classList.toggle('free-pointer', freePointer());
  controls?.setEnabled(playing);
  recorder.setPaused(!playing);
  overlay.classList.toggle('hidden', playing || panel.isOpen || !activeSceneId);
  if (!playing && ready) {
    status.textContent = 'Paused';
    startBtn.textContent = IS_TOUCH ? 'Tap to resume' : 'Click to resume';
  }
  updateHint();
}

function enableFallbackLook() {
  if (usedFallback || !controls) return;
  usedFallback = true;
  controls.dragLook = true;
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
    if (!lockEverWorked) return enableFallbackLook();
    setPlaying(false);
    status.textContent = 'One moment… click again';
  };
  let request;
  try {
    request = renderer.domElement.requestPointerLock();
  } catch {
    refused();
    return;
  }
  Promise.resolve(request).catch(refused);
}

function openPanel(tab) {
  if (!ready) return;
  panel.open(tab);
  setPlaying(false);
  document.exitPointerLock?.();
}

// Everything a button or a key can trigger.
function runAction(action) {
  if (!ready) return;
  switch (action) {
    case 'map':
    case 'settings': openPanel(action); break;
    case 'pause': setPlaying(false); break;
    case 'mode': controls.toggleMode(); break;
    case 'light': showToast(lighting.cycle()); break;
    case 'weather': showToast(weather.cycle()); break;
    case 'sound': showToast(ambience.toggleMute() ? 'Sound off' : 'Sound on'); break;
    case 'photo': takePhoto(); break;
    case 'record': toggleRecording(); break;
    case 'save': saveView(); break;
    case 'labels':
      setSetting('showLabels', !settings.showLabels);
      document.querySelector('[data-setting="showLabels"]').checked = settings.showLabels;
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
  if (forest) forest.group.visible = settings.showTrees;
  if (controls) controls.dragLook = freePointer();
}

function listenForInput() {
  overlay.addEventListener('click', (e) => {
    if (!e.target.closest('[data-action]')) startExploring();
  });

  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === renderer.domElement;
    if (locked) lockEverWorked = true;
    if (locked && !ready) return document.exitPointerLock();
    // losing the lock only pauses when the lock was what we were playing with
    if (locked || !freePointer()) setPlaying(locked);
  });
  document.addEventListener('pointerlockerror', () => {
    if (!lockEverWorked) enableFallbackLook();
    else if (!panel.isOpen) setPlaying(false);
  });

  window.addEventListener('keydown', (e) => {
    if (!ready || videoDialog.isOpen) return;
    if (e.code === 'Escape') {
      if (panel.isOpen) {
        panel.hide();
        setPlaying(false); // the browser won't re-capture the mouse from Esc
      } else if (freePointer()) setPlaying(false);
      else document.exitPointerLock();
      return;
    }
    // leave browser shortcuts and form fields alone
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target.closest?.('input, select')) return;
    if (panel.isOpen) {
      if (e.code === 'KeyG' || e.code === 'KeyO') {
        const tab = e.code === 'KeyG' ? 'map' : 'settings';
        if (panel.tab === tab) panel.close();
        else panel.open(tab);
      }
      return;
    }
    const action = {
      KeyL: 'light', KeyR: 'weather', KeyM: 'sound', KeyG: 'map', KeyO: 'settings',
      KeyP: 'photo', KeyV: 'record', KeyB: 'save', KeyT: 'labels',
    }[e.code];
    if (action) runAction(action);
    const n = e.code.match(/^Digit([1-5])$/);
    if (n) showToast(lighting.set(Number(n[1]) - 1));
  });
}

// --- Places, saved views, photos ---

function refreshPlaces() {
  const saved = savedViews.list(activeSceneId).map((v) => ({
    name: v.name, kind: 'saved', saved: v.id, angles: { yaw: v.yaw, pitch: v.pitch },
    pos: new THREE.Vector3(v.x, v.y, v.z),
  }));
  places = [...saved, ...landmarks];
  labels.setPlaces(landmarks);
}

function moveCamera(pos, angles) {
  controls.flyTo(pos, angles);
  if (REDUCED_MOTION.matches) {
    controls.skipFlight();
    controls.update(0);
    forest.prewarm(camera);
  }
  panel.hide();
  startExploring();
}

function goToPlace(place) {
  if (place.saved) {
    moveCamera(place.pos, place.angles);
  } else {
    const { pos, look } = viewFor(place, terrain);
    moveCamera(pos, controls.anglesTo(pos, look));
  }
  showToast(place.name);
}

// Arrive above a clicked map point, still facing the same way.
function goToPoint(x, z) {
  const pos = new THREE.Vector3(x, 0, z);
  terrain.clampToBounds(pos);
  pos.y = terrain.heightAt(pos.x, pos.z) + 150;
  moveCamera(pos, { yaw: controls.yaw, pitch: -0.15 });
}

function saveView() {
  const views = savedViews.list(activeSceneId);
  const taken = new Set(views.map((v) => v.name));
  let n = 1;
  while (taken.has(`View ${n}`)) n++;
  const { x, y, z } = camera.position;
  const view = { id: crypto.randomUUID?.() ?? String(Date.now()), name: `View ${n}`, x, y, z, yaw: controls.yaw, pitch: controls.pitch };
  if (!savedViews.save(activeSceneId, [view, ...views])) {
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

function tickFrame(now) {
  if (!ready) return;
  const dt = Math.min(Math.max(now - lastFrame, 0) / 1000, 0.1);
  lastFrame = now;
  tick(dt);
}

function tick(dt) {
  const prev = hudTimer <= 0 ? camera.position.clone() : null;
  controls.update(dt);
  weather.update(dt, camera);
  lighting.update(dt);
  forest.update(camera, dt);
  const storm = weather.mod.rain > 0.4 || weather.mod.snowFall > 0.4;
  wildlife.update(dt, camera, lighting.night, storm);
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
      if (settings.showMinimap) sceneMap.drawMini(minimap, camera, controls.yaw, aglNum, places);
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

// tools/inspect/verify.mjs drives the app through this handle.
if (import.meta.env.DEV) {
  Object.defineProperty(window, '__app', {
    get: () => ({
      renderer, scene, camera, terrain, forest, village, weather, wildlife,
      lighting, controls, places,
    }),
  });
}
