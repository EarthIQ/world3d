import { db } from '../data/db.ts';
import type { SceneSummary } from '../data/types.ts';
import { byId } from '../shared/dom.ts';
import { errorMessage } from '../shared/error-message.ts';
import { distanceKm } from '../shared/geo.ts';
import { showToast } from '../shared/toast.ts';
import { savedViews } from '../viewer/places.ts';
import { progress } from './progress.ts';
import { exportScene, importScene } from './scene-files.ts';

// The start screen: every scene as a card, plus import.

const sceneList = byId('scene-list');
let openScene: (id: string, name: string) => void;

export function initSceneList(onOpen: typeof openScene) {
  openScene = onOpen;
  const fileInput = byId<HTMLInputElement>('file-import');
  byId('btn-import-scene').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => handleImport(fileInput));
  renderSceneList();
}

export async function renderSceneList() {
  let scenes: SceneSummary[] = [];
  try {
    scenes = await db.listScenes();
  } catch (err) {
    console.error(err);
    showToast('Saved scenes are unavailable: this browser is blocking local storage', 5000);
  }
  scenes.sort((a, b) => b.createdAt - a.createdAt); // newest first
  sceneList.replaceChildren(...scenes.map(createSceneCard));
  byId('scenes').hidden = !scenes.length;
  byId('scene-empty').hidden = scenes.length > 0;
}

const ICONS = {
  rename: 'M4 20h4L19 9l-4-4L4 16v4ZM12.5 7.5l4 4',
  export: 'M12 15V4M7.5 8.5 12 4l4.5 4.5M4.5 19.5h15',
  delete: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10.5 11v5M13.5 11v5',
};

function createSceneCard(sceneData: SceneSummary) {
  const card = document.createElement('article');
  card.className = 'scene-card';

  const thumb = document.createElement('img');
  thumb.className = 'scene-thumb';
  thumb.alt = '';
  if (sceneData.thumbnail) {
    thumb.src = URL.createObjectURL(sceneData.thumbnail);
    thumb.onload = thumb.onerror = () => URL.revokeObjectURL(thumb.src);
  }

  const title = document.createElement('h3');
  title.className = 'scene-title';
  title.textContent = title.title = sceneData.name;

  const { south, west, north, east } = sceneData.bbox;
  const width = distanceKm(south, west, south, east);
  const height = distanceKm(south, west, north, west);
  const meta = document.createElement('p');
  meta.className = 'scene-meta';
  meta.textContent = [
    `${width.toFixed(1)} × ${height.toFixed(1)} km`,
    `${(sceneData.sizeEstimate / (1024 * 1024)).toFixed(1)} MB`,
    new Date(sceneData.createdAt).toLocaleDateString(),
  ].join(' · ');

  // The Explore button's click area covers the whole card (see .scene-explore)
  const exploreBtn = document.createElement('button');
  exploreBtn.className = 'btn btn-secondary scene-explore';
  exploreBtn.textContent = 'Explore';
  exploreBtn.setAttribute('aria-label', `Explore ${sceneData.name}`);
  exploreBtn.onclick = () => openScene(sceneData.id, sceneData.name);

  const actions = document.createElement('div');
  actions.className = 'scene-actions';
  actions.append(
    exploreBtn,
    iconButton('Rename', ICONS.rename, sceneData.name, () => renameScene(sceneData)),
    iconButton('Export', ICONS.export, sceneData.name, () => exportScene(sceneData.id)),
    iconButton('Delete', ICONS.delete, sceneData.name, () => deleteScene(sceneData)),
  );

  const info = document.createElement('div');
  info.className = 'scene-info';
  info.append(title, meta, actions);
  card.append(thumb, info);
  return card;
}

function iconButton(label: string, path: string, sceneName: string, onClick: () => void) {
  const btn = document.createElement('button');
  btn.className = `btn btn-icon${label === 'Delete' ? ' btn-danger' : ''}`;
  btn.title = label;
  btn.setAttribute('aria-label', `${label} ${sceneName}`);
  btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" /></svg>`;
  btn.onclick = onClick;
  return btn;
}

async function handleImport(input: HTMLInputElement) {
  const file = input.files?.[0];
  input.value = ''; // so the same file can be picked again
  if (!file) return;
  progress.show();
  try {
    await importScene(file, progress.set);
    renderSceneList();
  } catch (err) {
    alert(`Failed to import scene ZIP: ${errorMessage(err)}`);
  } finally {
    progress.hide();
  }
}

async function deleteScene({ id, name }: SceneSummary) {
  if (confirm(`Delete "${name}"? Its saved views are deleted too.`)) {
    await db.deleteScene(id);
    savedViews.remove(id);
    renderSceneList();
  }
}

async function renameScene({ id, name }: SceneSummary) {
  const next = prompt('Scene name', name)?.trim();
  if (!next || next === name) return;
  try {
    await db.renameScene(id, next);
  } catch (err) {
    showToast(`Could not rename the scene: ${errorMessage(err)}`, 5000);
  }
  renderSceneList();
}
