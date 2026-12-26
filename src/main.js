import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { installAtmosphere } from './atmosphere.js';
import { Terrain } from './terrain.js';
import { ExploreControls } from './controls.js';
import { Forest } from './trees.js';
import { Waterfalls } from './waterfalls.js';
import { Lighting } from './lighting.js';
import { Weather } from './weather.js';
import { Wildlife } from './wildlife.js';
import { Village } from './village.js';
import { Ambience } from './audio.js';
import { db } from './db.js';
import { downloadScene, estimateSizeMB } from './downloader.js';
import { settings, setSetting, onSettingsChange, fmtHeight, fmtSpeed, IS_TOUCH } from './settings.js';
import { buildPlaces, viewFor, savedViews } from './places.js';
import { SceneMap } from './map2d.js';
import { Labels } from './labels.js';
import { Panel } from './panel.js';
import { setupTouch } from './touch.js';

installAtmosphere();

// --- DOM Elements ---
const dashboard = document.getElementById('dashboard');
const mapModal = document.getElementById('map-modal');
const progressOverlay = document.getElementById('progress-overlay');
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlay-title');
const status = document.getElementById('status');
const startBtn = document.getElementById('start');
const hud = document.getElementById('hud');
const hint = document.getElementById('hint');
const toast = document.getElementById('toast');
const backToMenuBtn = document.getElementById('back-to-menu');
const sceneList = document.getElementById('scene-list');
const minimap = document.getElementById('minimap');

const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

// Starting points for the area picker
const PRESETS = [
  { name: 'Mount Everest', lat: 27.9881, lon: 86.925, km: 12 },
  { name: 'Machapuchare', lat: 28.495, lon: 83.949, km: 12 },
  { name: 'Matterhorn', lat: 45.9764, lon: 7.6586, km: 8 },
  { name: 'Mount Fuji', lat: 35.3606, lon: 138.7274, km: 12 },
  { name: 'Grand Canyon', lat: 36.0985, lon: -112.0963, km: 12 },
  { name: 'Geirangerfjord', lat: 62.105, lon: 7.13, km: 10 },
];

// --- Three.js Globals ---
let renderer, scene, camera, sky;
let terrain, forest, waterfalls, weather, wildlife, village, lighting, controls, ambience;
let sceneMap, labels, panel;
let landmarks = []; // fixed places of the loaded scene
let places = [];    // landmarks + the user's saved views
let clock = new THREE.Clock();
let activeSceneId = null;
let ready = false;
let usedFallback = false;
let lockEverWorked = false;
let toastTimer = 0;
let hudTimer = 0;
let loadToken = 0;       // bumped on enter/exit so a stale load can tell it was abandoned
let buildAbort = null;   // cancels the scene download in progress

// --- Leaflet Map Globals ---
let map, selectionRect, selectedBbox;

// --- Initialize App ---
initApp();

function initApp() {
  // Setup Three.js boilerplate once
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

  // Setup Dashboard event listeners
  document.getElementById('btn-create-scene').addEventListener('click', openMapSelector);
  document.getElementById('btn-import-scene').addEventListener('click', () => document.getElementById('file-import').click());
  document.getElementById('file-import').addEventListener('change', handleImportScene);
  document.getElementById('btn-cancel-map').addEventListener('click', closeMapSelector);
  document.getElementById('btn-generate-scene').addEventListener('click', handleGenerateScene);
  document.getElementById('btn-cancel-build').addEventListener('click', () => buildAbort?.abort());
  document.getElementById('size-input').addEventListener('input', () => {
    updateSelectionBox();
    if (!map.getBounds().contains(selectionRect.getBounds())) map.fitBounds(selectionRect.getBounds(), { animate: false });
  });
  const chips = document.getElementById('preset-chips');
  for (const p of PRESETS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = p.name;
    chip.addEventListener('click', () => selectLocation(p.lat, p.lon, p.name, p.km));
    chips.append(chip);
  }
  
  // Dashboard Map search UI
  document.getElementById('btn-search').addEventListener('click', handleMapSearch);
  document.getElementById('search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleMapSearch();
  });

  backToMenuBtn.addEventListener('click', exit3DView);

  // Resize listener
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // Render scenes list
  renderSceneList();
}

// --- Dashboard Functions ---
async function renderSceneList() {
  const cards = [createSceneCard({
    id: 'yosemite',
    name: 'Yosemite Valley (Default)',
    bbox: { west: -119.78, east: -119.48, south: 37.66, north: 37.79 },
    createdAt: new Date('2026-01-01').getTime(),
    isDefault: true
  })];

  // Add custom scenes from IndexedDB, newest first
  try {
    const customScenes = await db.listScenes();
    customScenes.sort((a, b) => b.createdAt - a.createdAt);
    cards.push(...customScenes.map(createSceneCard));
    if (!customScenes.length) {
      const empty = document.createElement('p');
      empty.className = 'scene-empty';
      empty.textContent = 'Scenes you build or import appear here. They are stored in this browser.';
      cards.push(empty);
    }
  } catch (err) {
    console.error(err);
    showToast('Saved scenes are unavailable: this browser is blocking local storage', 5000);
  }
  sceneList.replaceChildren(...cards);
}

function createSceneCard(sceneData) {
  const card = document.createElement('div');
  card.className = 'scene-card';

  const thumb = document.createElement('img');
  thumb.className = 'scene-thumb';
  thumb.alt = '';
  if (sceneData.isDefault) {
    thumb.src = 'data/tex/3_2.jpg';
  } else if (sceneData.thumbnail) {
    thumb.src = URL.createObjectURL(sceneData.thumbnail);
    thumb.onload = thumb.onerror = () => URL.revokeObjectURL(thumb.src);
  }
  card.appendChild(thumb);

  const info = document.createElement('div');
  info.className = 'scene-info';

  const title = document.createElement('h3');
  title.className = 'scene-title';
  title.textContent = sceneData.name;
  info.appendChild(title);

  const meta = document.createElement('div');
  meta.className = 'scene-meta';
  
  const width = getDistance(sceneData.bbox.south, sceneData.bbox.west, sceneData.bbox.south, sceneData.bbox.east);
  const height = getDistance(sceneData.bbox.south, sceneData.bbox.west, sceneData.bbox.north, sceneData.bbox.west);
  const sizeText = `${width.toFixed(1)} x ${height.toFixed(1)} km`;

  const sizeMeta = document.createElement('span');
  sizeMeta.textContent = `Size: ${sizeText}`;
  meta.appendChild(sizeMeta);

  if (sceneData.sizeEstimate) {
    const mbMeta = document.createElement('span');
    mbMeta.textContent = `Disk: ${(sceneData.sizeEstimate / (1024 * 1024)).toFixed(1)} MB`;
    meta.appendChild(mbMeta);
  }

  const dateMeta = document.createElement('span');
  dateMeta.textContent = new Date(sceneData.createdAt).toLocaleDateString();
  meta.appendChild(dateMeta);

  info.appendChild(meta);
  card.appendChild(info);

  const actions = document.createElement('div');
  actions.className = 'scene-actions';

  const playBtn = document.createElement('button');
  playBtn.className = 'btn btn-primary';
  playBtn.textContent = 'Explore';
  playBtn.onclick = () => enter3DView(sceneData.id, sceneData.name);
  actions.appendChild(playBtn);

  if (!sceneData.isDefault) {
    const renameBtn = document.createElement('button');
    renameBtn.className = 'btn btn-quiet';
    renameBtn.textContent = 'Rename';
    renameBtn.onclick = () => handleRenameScene(sceneData);
    actions.appendChild(renameBtn);

    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'btn btn-secondary';
    downloadBtn.textContent = 'Export';
    downloadBtn.onclick = () => handleExportScene(sceneData.id);
    actions.appendChild(downloadBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'btn btn-danger';
    deleteBtn.textContent = 'Delete';
    deleteBtn.onclick = () => handleDeleteScene(sceneData);
    actions.appendChild(deleteBtn);
  }

  card.appendChild(actions);
  return card;
}

// --- Map Selector ---
function openMapSelector() {
  mapModal.classList.remove('hidden');
  
  // Lazily initialize Leaflet Map
  if (!map) {
    map = L.map('map').setView([37.73, -119.58], 11);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '© OpenStreetMap contributors'
    }).addTo(map);

    map.on('move', updateSelectionBox);
  }
  
  // the map was hidden until now, so Leaflet has to measure it again
  map.invalidateSize();
  updateSelectionBox();
}

function closeMapSelector() {
  mapModal.classList.add('hidden');
  document.getElementById('search-results').hidden = true;
}

// The selection is a square of the chosen size, always centered on the map.
function updateSelectionBox() {
  if (!map) return;
  const km = Number(document.getElementById('size-input').value);
  const squareAround = ({ lat, lng }) => {
    const dLat = km / 2 / 111.195;
    const dLng = dLat / Math.cos(lat * Math.PI / 180);
    return { west: lng - dLng, east: lng + dLng, south: lat - dLat, north: lat + dLat };
  };
  const center = map.getCenter();
  const box = squareAround(center);
  const corners = [[box.south, box.west], [box.north, box.east]];
  if (!selectionRect) {
    selectionRect = L.rectangle(corners, { color: '#3b82f6', weight: 2, fillOpacity: 0.15, interactive: false }).addTo(map);
  } else {
    selectionRect.setBounds(corners);
  }

  selectedBbox = squareAround(center.wrap());
  let problem = '';
  if (Math.abs(center.lat) > 80) problem = 'Too close to the pole. Pick somewhere below 80° latitude.';
  else if (selectedBbox.west < -180 || selectedBbox.east > 180) problem = 'Areas that cross the date line are not supported.';

  document.getElementById('stat-size').textContent = `${km} × ${km} km`;
  document.getElementById('stat-storage').textContent = problem ? '–' : `about ${Math.round(estimateSizeMB(selectedBbox))} MB`;
  const statusText = document.getElementById('stat-status');
  statusText.textContent = problem || 'Ready to build';
  statusText.style.color = problem ? '#f87171' : '#10b981';
  document.getElementById('btn-generate-scene').disabled = !!problem;
}

// Center the picker on a place and suggest its name for the scene, without
// overwriting a name the user typed.
let suggestedName = '';
function selectLocation(lat, lon, name, km) {
  if (km) document.getElementById('size-input').value = km;
  map.setView([lat, lon], 12, { animate: false });
  updateSelectionBox();
  map.fitBounds(selectionRect.getBounds(), { animate: false });
  const input = document.getElementById('scene-name-input');
  if (!input.value.trim() || input.value === suggestedName) input.value = name;
  suggestedName = name;
}

async function handleMapSearch() {
  const query = document.getElementById('search-input').value.trim();
  if (!query) return;
  const list = document.getElementById('search-results');
  const note = (text) => {
    const li = document.createElement('li');
    const p = document.createElement('p');
    p.textContent = text;
    li.append(p);
    list.replaceChildren(li);
    list.hidden = false;
  };

  note('Searching…');
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const results = await res.json();
    if (!results.length) {
      note('No places found. Try a different spelling or a nearby town.');
      return;
    }
    list.replaceChildren(...results.map((result) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = result.display_name;
      btn.addEventListener('click', () => {
        list.hidden = true;
        selectLocation(parseFloat(result.lat), parseFloat(result.lon), result.display_name.split(',')[0]);
      });
      li.append(btn);
      return li;
    }));
  } catch (err) {
    console.error('Nominatim geocoder error', err);
    note('Search is unavailable right now. You can still drag the map.');
  }
}

async function handleGenerateScene() {
  const name = document.getElementById('scene-name-input').value.trim() || 'My Valley';
  const bbox = selectedBbox;

  closeMapSelector();
  progressOverlay.classList.remove('hidden');
  const bar = document.getElementById('progress-bar-fill');
  const detail = document.getElementById('progress-detail');

  buildAbort = new AbortController();
  const { signal } = buildAbort;
  bar.style.width = '0%';
  document.getElementById('btn-cancel-build').hidden = false;

  try {
    const { id, warnings } = await downloadScene(bbox, name, (msg, pct) => {
      detail.textContent = msg;
      bar.style.width = `${pct}%`;
    }, signal);

    enter3DView(id, name);
    if (warnings.length) showToast(`Built, but some data could not be downloaded: ${warnings.join('; ')}`, 8000);
  } catch (err) {
    if (signal.aborted) showToast('Build cancelled');
    else alert(`Scene generation failed: ${err.message}\n\nCheck your connection and try again.`);
  } finally {
    buildAbort = null;
    progressOverlay.classList.add('hidden');
  }
}

// --- Import / Export Scenes ---
async function handleExportScene(id) {
  const sceneData = await db.getScene(id);
  if (!sceneData) return;

  const zip = new JSZip();
  zip.file('scene_metadata.json', JSON.stringify({
    id: sceneData.id,
    name: sceneData.name,
    bbox: sceneData.bbox,
    createdAt: sceneData.createdAt,
    savedViews: savedViews.list(id)
  }));
  zip.file('manifest.json', JSON.stringify(sceneData.manifest));
  zip.file('heights.bin', sceneData.heights);
  zip.file('forest.png', sceneData.forest);
  zip.file('osm.json', JSON.stringify(sceneData.osm));

  const texFolder = zip.folder('textures');
  for (const key in sceneData.textures) {
    if (sceneData.textures[key]) {
      texFolder.file(`${key}.jpg`, sceneData.textures[key]);
    }
  }

  const content = await zip.generateAsync({ type: 'blob' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(content);
  link.download = `${sceneData.name.replace(/\s+/g, '_')}_3dscene.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

async function handleImportScene(e) {
  const file = e.target.files[0];
  e.target.value = ''; // so the same file can be picked again
  if (!file) return;

  progressOverlay.classList.remove('hidden');
  document.getElementById('btn-cancel-build').hidden = true;
  const bar = document.getElementById('progress-bar-fill');
  const detail = document.getElementById('progress-detail');

  detail.textContent = 'Parsing zip archive...';
  bar.style.width = '20%';

  try {
    const zip = await JSZip.loadAsync(file);
    const meta = JSON.parse(await zip.file('scene_metadata.json').async('text'));
    const manifest = JSON.parse(await zip.file('manifest.json').async('text'));
    const heights = await zip.file('heights.bin').async('arraybuffer');
    const forest = await zip.file('forest.png').async('blob');
    const osm = JSON.parse(await zip.file('osm.json').async('text'));
    
    bar.style.width = '60%';
    detail.textContent = 'Importing satellite textures...';

    const textures = {};
    const texFolder = zip.folder('textures');
    const texFiles = [];
    texFolder.forEach((relPath, fileObj) => {
      if (!fileObj.dir) texFiles.push(fileObj);
    });

    for (let i = 0; i < texFiles.length; i++) {
      const fileObj = texFiles[i];
      const texKey = fileObj.name.replace('textures/', '').replace('.jpg', '');
      const blob = await fileObj.async('blob');
      textures[texKey] = blob;
    }

    const importedScene = {
      id: meta.id,
      name: meta.name,
      bbox: meta.bbox,
      manifest,
      heights,
      forest,
      osm,
      textures,
      createdAt: meta.createdAt || Date.now()
    };

    bar.style.width = '90%';
    detail.textContent = 'Saving scene locally...';
    await db.saveScene(importedScene);
    if (meta.savedViews?.length) savedViews.save(meta.id, meta.savedViews);
    
    bar.style.width = '100%';
    setTimeout(() => {
      progressOverlay.classList.add('hidden');
      renderSceneList();
    }, 500);
  } catch (err) {
    alert(`Failed to import scene ZIP: ${err.message}`);
    progressOverlay.classList.add('hidden');
  }
}

async function handleDeleteScene({ id, name }) {
  if (confirm(`Delete "${name}"? Its saved views are deleted too.`)) {
    await db.deleteScene(id);
    savedViews.remove(id);
    renderSceneList();
  }
}

async function handleRenameScene({ id, name }) {
  const next = prompt('Scene name', name)?.trim();
  if (!next || next === name) return;
  try {
    await db.renameScene(id, next);
  } catch (err) {
    showToast(`Could not rename the scene: ${err.message}`, 5000);
  }
  renderSceneList();
}

// --- 3D View Transitions ---
async function enter3DView(sceneId, sceneName) {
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
    cleanupThreeScene();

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

    waterfalls = new Waterfalls(scene, terrain);
    forest = new Forest(scene, terrain);
    weather = new Weather(scene, terrain);
    wildlife = new Wildlife(scene, terrain);
    village = new Village(scene, terrain);
    await village.loading; // it clears trees off roads and roofs before any are grown
    if (token !== loadToken) return;
    
    lighting = new Lighting({ renderer, scene, sky, terrain, forest, falls: waterfalls });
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
    landmarks = buildPlaces(terrain, sceneId === 'yosemite');
    refreshPlaces();
    applySettings();

    // Open on the scene's headline view: Tunnel View, or the highest peak
    const first = landmarks.find((p) => p.kind === 'high')
      ?? landmarks.reduce((a, b) => (b.kind === 'peak' && (a.kind !== 'peak' || b.pos.y > a.pos.y) ? b : a));
    const spawn = viewFor(sceneId === 'yosemite' ? landmarks[0] : first, terrain);
    camera.position.copy(spawn.pos);
    controls.lookAt(spawn.look);

    forest.prewarm(camera);

    ready = true;
    status.textContent = 'Real elevation data & satellite imagery — true to scale';
    startBtn.textContent = 'Click to explore';
    startBtn.classList.remove('disabled');
    document.getElementById('overlay-actions').hidden = false;

    // Start tick loops
    clock.getDelta(); // reset clock
    renderer.setAnimationLoop(tickFrame);

  } catch (err) {
    if (token !== loadToken) return;
    status.textContent = `Failed to load terrain data: ${err.message}`;
    status.classList.add('error');
    console.error(err);
  }
}

function exit3DView() {
  loadToken++;
  document.exitPointerLock?.();
  renderer.setAnimationLoop(null);
  panel.hide();

  cleanupThreeScene();
  ambience.stop();

  backToMenuBtn.style.display = 'none';
  overlay.classList.add('hidden');
  document.body.classList.remove('playing');
  dashboard.classList.remove('hidden');

  renderSceneList();
}

function cleanupThreeScene() {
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
  waterfalls = null;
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

function disposeNode(node) {
  if (node.isInstancedMesh) node.dispose();
  if (node.geometry) node.geometry.dispose();
  for (const material of [node.material].flat().filter(Boolean)) {
    // satellite textures are by far the largest GPU allocation
    if (material.map) material.map.dispose();
    material.dispose();
  }
  if (node.children) {
    node.children.forEach(disposeNode);
  }
}

// --- WebGL Controls HUD Events ---
function showToast(text, ms = 2600) {
  toast.textContent = text;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), ms);
}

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
  if (!ready) return;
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
  // copy the canvas in the same task as the render, before the browser clears it
  renderer.render(scene, camera);
  const src = renderer.domElement;
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d');
  ctx.drawImage(src, 0, 0);
  const size = Math.max(10, Math.round(out.height / 80));
  ctx.font = `${size}px sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.shadowColor = '#000';
  ctx.shadowBlur = 4;
  ctx.fillText('Imagery: Esri · Elevation: AWS Terrain Tiles · Tree cover: © ESA WorldCover 2021 · © OpenStreetMap', out.width - size, out.height - size);
  out.toBlob((blob) => {
    if (!blob) return showToast('Could not save the photo');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${overlayTitle.textContent.replace(/[^\p{L}\p{N}]+/gu, '_')}_${Date.now()}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    showToast('Photo saved to your downloads');
  }, 'image/png');
}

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
  if (!ready) return;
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
    KeyP: 'photo', KeyB: 'save', KeyT: 'labels',
  }[e.code];
  if (action) runAction(action);
  const n = e.code.match(/^Digit([1-5])$/);
  if (n) showToast(lighting.set(Number(n[1]) - 1));
});

// --- Main Simulation Loop ---
function tickFrame() {
  if (!ready) return;
  const dt = Math.min(clock.getDelta(), 0.1);
  tick(dt);
}

function tick(dt) {
  const prev = hudTimer <= 0 ? camera.position.clone() : null;
  controls.update(dt);
  weather.update(dt, camera);
  lighting.update(dt);
  waterfalls.update(dt);
  forest.update(camera, dt);
  const storm = weather.mod.rain > 0.4 || weather.mod.snowFall > 0.4;
  wildlife.update(dt, camera, lighting.night, storm);
  village.update(dt, lighting.night, weather.mod.snow);
  renderer.render(scene, camera);
  if (settings.showLabels) labels.update(camera);

  hudTimer -= dt;
  if (hudTimer <= 0) {
    hudTimer = 0.15;
    const aglNum = camera.position.y - terrain.heightAt(camera.position.x, camera.position.z);
    const conditions = `${lighting.label} · ${weather.label}`;
    const heading = headingLabel(controls.yaw);
    hud.textContent =
      controls.mode === 'fly'
        ? `Flying ${fmtSpeed(controls.flySpeed)} · ${heading}\n${fmtHeight(camera.position.y)} · ${fmtHeight(aglNum)} above ground\n${conditions}`
        : `Walking · ${heading}\nElevation ${fmtHeight(camera.position.y)}\n${conditions}`;
    if (document.body.classList.contains('playing')) {
      if (settings.showLabels) labels.refresh(camera);
      if (settings.showMinimap) sceneMap.drawMini(minimap, camera, controls.yaw, aglNum, places);
    }
    const speed = prev ? prev.distanceTo(camera.position) / Math.max(dt, 1e-4) : 0;
    ambience.update(waterfalls.nearest(camera.position), aglNum, speed, {
      night: lighting.night,
      rain: weather.mod.rain,
      snow: weather.mod.snow,
      forest: terrain.forestAt(camera.position.x, camera.position.z),
      windAud: weather.mod.windAud,
    });
  }
}

function headingLabel(yaw) {
  const deg = Math.round(((-yaw * 180 / Math.PI) % 360 + 360) % 360) % 360;
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return `${names[Math.round(deg / 45) % 8]} ${deg}°`;
}

// The scripts in tools/ drive the app through this handle.
if (import.meta.env.DEV) {
  Object.defineProperty(window, '__app', {
    get: () => ({
      renderer, scene, camera, terrain, forest, village, weather, wildlife,
      lighting, controls, places, falls: waterfalls,
    }),
  });
}

// --- Distance Calculation Helper ---
function getDistance(lat1, lon1, lat2, lon2) {
  const R = 6371; // km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
