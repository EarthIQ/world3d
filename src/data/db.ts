import type { SceneData, SceneSummary } from './types.ts';

const DB_NAME = '3d_valley_db';
const DB_VERSION = 1;
const STORE_NAME = 'scenes';

function initDB() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
  });
}

export const db = {
  async saveScene(scene: SceneData) {
    const database = await initDB();
    return new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      store.put(scene);

      // wait for the commit: running out of quota only shows up as an abort
      transaction.oncomplete = () => resolve();
      transaction.onabort = () =>
        reject(
          transaction.error?.name === 'QuotaExceededError'
            ? new Error('Not enough browser storage. Delete a scene and try again.')
            : transaction.error,
        );
    });
  },

  async renameScene(id: string, name: string) {
    const scene = await this.getScene(id);
    if (scene) await this.saveScene({ ...scene, name });
  },

  async getScene(id: string) {
    const database = await initDB();
    return new Promise<SceneData | undefined>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request: IDBRequest<SceneData | undefined> = store.get(id);

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },

  async listScenes() {
    const database = await initDB();
    return new Promise<SceneSummary[]>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request: IDBRequest<SceneData[]> = store.getAll();

      request.onsuccess = () => {
        // Map to metadata to avoid returning huge chunks of binary data when just listing
        const scenes: SceneSummary[] = request.result.map((scene) => ({
          id: scene.id,
          name: scene.name,
          bbox: scene.bbox,
          createdAt: scene.createdAt || Date.now(),
          sizeEstimate: calculateEstimateSize(scene),
          thumbnail: centerTexture(scene),
        }));
        resolve(scenes);
      };
      request.onerror = () => reject(request.error);
    });
  },

  async deleteScene(id: string) {
    const database = await initDB();
    return new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.delete(id);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  },
};

// The satellite image of the middle chunk doubles as the scene's thumbnail.
function centerTexture({ manifest, textures }: SceneData) {
  if (!manifest || !textures) return null;
  const cx = Math.floor(manifest.cols / manifest.chunkTiles / 2);
  const cy = Math.floor(manifest.rows / manifest.chunkTiles / 2);
  return textures[`${cx}_${cy}`] ?? Object.values(textures)[0] ?? null;
}

function calculateEstimateSize(scene: SceneData) {
  let bytes = 0;
  if (scene.heights) bytes += scene.heights.byteLength || 0;
  if (scene.forest) bytes += scene.forest.size || 0;
  if (scene.osm) bytes += JSON.stringify(scene.osm).length || 0;
  if (scene.textures) {
    for (const key in scene.textures) {
      bytes += scene.textures[key]?.size || 0;
    }
  }
  return bytes;
}
