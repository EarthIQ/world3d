import { db } from '../data/db.js';
import { downloadFile } from '../shared/download-file.js';
import { savedViews } from '../viewer/places.js';

// Scenes as .zip files, for backup and sharing. JSZip loads only when needed.

export async function exportScene(id) {
  const sceneData = await db.getScene(id);
  if (!sceneData) return;

  const { default: JSZip } = await import('jszip');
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
  downloadFile(content, `${sceneData.name.replace(/\s+/g, '_')}_3dscene.zip`);
}

export async function importScene(file, onProgress) {
  onProgress('Parsing zip archive...', 20);
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(file);
  const meta = JSON.parse(await zip.file('scene_metadata.json').async('text'));
  const manifest = JSON.parse(await zip.file('manifest.json').async('text'));
  const heights = await zip.file('heights.bin').async('arraybuffer');
  const forest = await zip.file('forest.png').async('blob');
  const osm = JSON.parse(await zip.file('osm.json').async('text'));

  onProgress('Importing satellite textures...', 60);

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

  onProgress('Saving scene locally...', 90);
  await db.saveScene(importedScene);
  if (meta.savedViews?.length) savedViews.save(meta.id, meta.savedViews);
  onProgress('Done', 100);
}
