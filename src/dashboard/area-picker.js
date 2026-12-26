import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { downloadScene, estimateSizeMB } from '../data/downloader.js';
import { showToast } from '../shared/toast.js';
import { progress } from './progress.js';

// "Build New Scene": choose a square on the map, then download it.

// Starting points for the area picker
const PRESETS = [
  { name: 'Mount Everest', lat: 27.9881, lon: 86.925, km: 12 },
  { name: 'Machapuchare', lat: 28.495, lon: 83.949, km: 12 },
  { name: 'Matterhorn', lat: 45.9764, lon: 7.6586, km: 8 },
  { name: 'Mount Fuji', lat: 35.3606, lon: 138.7274, km: 12 },
  { name: 'Grand Canyon', lat: 36.0985, lon: -112.0963, km: 12 },
  { name: 'Geirangerfjord', lat: 62.105, lon: 7.13, km: 10 },
];

const mapModal = document.getElementById('map-modal');
let map, selectionRect, selectedBbox;
let suggestedName = '';
let onBuilt; // (id, name) => void

export function initAreaPicker(onSceneBuilt) {
  onBuilt = onSceneBuilt;
  document.getElementById('btn-create-scene').addEventListener('click', openPicker);
  document.getElementById('btn-cancel-map').addEventListener('click', closePicker);
  document.getElementById('btn-generate-scene').addEventListener('click', buildScene);
  document.getElementById('size-input').addEventListener('input', () => {
    updateSelectionBox();
    if (!map.getBounds().contains(selectionRect.getBounds())) map.fitBounds(selectionRect.getBounds(), { animate: false });
  });
  addPresetChips('preset-chips', selectPreset);
  addPresetChips('start-chips', (preset) => { // on the start screen, before any scene exists
    openPicker();
    selectPreset(preset);
  });
  document.getElementById('btn-search').addEventListener('click', handleMapSearch);
  document.getElementById('search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleMapSearch();
  });
}

function addPresetChips(containerId, onPick) {
  document.getElementById(containerId).append(...PRESETS.map((preset) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.textContent = preset.name;
    chip.addEventListener('click', () => onPick(preset));
    return chip;
  }));
}

const selectPreset = (p) => selectLocation(p.lat, p.lon, p.name, p.km);

function openPicker() {
  mapModal.classList.remove('hidden');

  // Lazily initialize Leaflet Map
  if (!map) {
    map = L.map('map').setView([PRESETS[0].lat, PRESETS[0].lon], 11);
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

function closePicker() {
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

async function buildScene() {
  const name = document.getElementById('scene-name-input').value.trim() || 'My Valley';
  const abort = new AbortController();
  closePicker();
  progress.show(() => abort.abort());

  try {
    const { id, warnings } = await downloadScene(selectedBbox, name, progress.set, abort.signal);
    onBuilt(id, name);
    if (warnings.length) showToast(`Built, but some data could not be downloaded: ${warnings.join('; ')}`, 8000);
  } catch (err) {
    if (abort.signal.aborted) showToast('Build cancelled');
    else alert(`Scene generation failed: ${err.message}\n\nCheck your connection and try again.`);
  } finally {
    progress.hide();
  }
}
