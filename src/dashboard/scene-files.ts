import type JSZip from 'jszip';
import { db } from '../data/db.ts';
import type { Bbox, OnProgress, SceneData } from '../data/types.ts';
import { downloadFile } from '../shared/download-file.ts';
import { savedViews, type SavedView } from '../viewer/places.ts';

// Scenes as .zip files, for backup and sharing. JSZip loads only when needed.

// scene_metadata.json inside the zip
interface SceneMetadata {
  id: string;
  name: string;
  bbox: Bbox;
  createdAt?: number;
  savedViews?: SavedView[];
}

function entry(zip: JSZip, name: string) {
  const file = zip.file(name);
  if (!file) throw new Error(`${name} is missing from the archive`);
  return file;
}

export async function exportScene(id: string) {
  const sceneData = await db.getScene(id);
  if (!sceneData) return;

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const metadata: SceneMetadata = {
    id: sceneData.id,
    name: sceneData.name,
    bbox: sceneData.bbox,
    createdAt: sceneData.createdAt,
    savedViews: savedViews.list(id),
  };
  zip.file('scene_metadata.json', JSON.stringify(metadata));
  zip.file('manifest.json', JSON.stringify(sceneData.manifest));
  zip.file('heights.bin', sceneData.heights);
  zip.file('forest.png', sceneData.forest ?? '');
  zip.file('osm.json', JSON.stringify(sceneData.osm));

  const texFolder = zip.folder('textures')!;
  for (const key in sceneData.textures) {
    const texture = sceneData.textures[key];
    if (texture) texFolder.file(`${key}.jpg`, texture);
  }

  const content = await zip.generateAsync({ type: 'blob' });
  downloadFile(content, `${sceneData.name.replace(/\s+/g, '_')}_3dscene.zip`);
}

export async function importScene(file: File, onProgress: OnProgress) {
  onProgress('Parsing zip archive...', 20);
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(file);
  const meta: SceneMetadata = JSON.parse(await entry(zip, 'scene_metadata.json').async('text'));
  const manifest = JSON.parse(await entry(zip, 'manifest.json').async('text'));
  const heights = await entry(zip, 'heights.bin').async('arraybuffer');
  const forest = await entry(zip, 'forest.png').async('blob');
  const osm = JSON.parse(await entry(zip, 'osm.json').async('text'));

  onProgress('Importing satellite textures...', 60);

  const textures: SceneData['textures'] = {};
  const texFolder = zip.folder('textures')!;
  const texFiles: JSZip.JSZipObject[] = [];
  texFolder.forEach((_path, fileObj) => {
    if (!fileObj.dir) texFiles.push(fileObj);
  });

  for (let i = 0; i < texFiles.length; i++) {
    const fileObj = texFiles[i];
    const texKey = fileObj.name.replace('textures/', '').replace('.jpg', '');
    const blob = await fileObj.async('blob');
    textures[texKey] = blob;
  }

  const importedScene: SceneData = {
    id: meta.id,
    name: meta.name,
    bbox: meta.bbox,
    manifest,
    heights,
    forest,
    osm,
    textures,
    createdAt: meta.createdAt || Date.now(),
  };

  onProgress('Saving scene locally...', 90);
  await db.saveScene(importedScene);
  if (meta.savedViews?.length) savedViews.save(meta.id, meta.savedViews);
  onProgress('Done', 100);
}
