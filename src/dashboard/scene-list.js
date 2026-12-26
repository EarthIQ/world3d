import { db } from '../data/db.js';
import { distanceKm } from '../shared/geo.js';
import { showToast } from '../shared/toast.js';
import { savedViews } from '../viewer/places.js';
import { progress } from './progress.js';
import { exportScene, importScene } from './scene-files.js';

// The start screen: every scene as a card, plus import.

const sceneList = document.getElementById('scene-list');
let openScene; // (id, name) => void

export function initSceneList(onOpen) {
  openScene = onOpen;
  const fileInput = document.getElementById('file-import');
  document.getElementById('btn-import-scene').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', handleImport);
  renderSceneList();
}

export async function renderSceneList() {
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
  
  const width = distanceKm(sceneData.bbox.south, sceneData.bbox.west, sceneData.bbox.south, sceneData.bbox.east);
  const height = distanceKm(sceneData.bbox.south, sceneData.bbox.west, sceneData.bbox.north, sceneData.bbox.west);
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
  playBtn.onclick = () => openScene(sceneData.id, sceneData.name);
  actions.appendChild(playBtn);

  if (!sceneData.isDefault) {
    const renameBtn = document.createElement('button');
    renameBtn.className = 'btn btn-quiet';
    renameBtn.textContent = 'Rename';
    renameBtn.onclick = () => renameScene(sceneData);
    actions.appendChild(renameBtn);

    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'btn btn-secondary';
    downloadBtn.textContent = 'Export';
    downloadBtn.onclick = () => exportScene(sceneData.id);
    actions.appendChild(downloadBtn);

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'btn btn-danger';
    deleteBtn.textContent = 'Delete';
    deleteBtn.onclick = () => deleteScene(sceneData);
    actions.appendChild(deleteBtn);
  }

  card.appendChild(actions);
  return card;
}

async function handleImport(e) {
  const file = e.target.files[0];
  e.target.value = ''; // so the same file can be picked again
  if (!file) return;
  progress.show();
  try {
    await importScene(file, progress.set);
    renderSceneList();
  } catch (err) {
    alert(`Failed to import scene ZIP: ${err.message}`);
  } finally {
    progress.hide();
  }
}

async function deleteScene({ id, name }) {
  if (confirm(`Delete "${name}"? Its saved views are deleted too.`)) {
    await db.deleteScene(id);
    savedViews.remove(id);
    renderSceneList();
  }
}

async function renameScene({ id, name }) {
  const next = prompt('Scene name', name)?.trim();
  if (!next || next === name) return;
  try {
    await db.renameScene(id, next);
  } catch (err) {
    showToast(`Could not rename the scene: ${err.message}`, 5000);
  }
  renderSceneList();
}
