import type { ExperimentMap } from './mapTypes';

const DB_NAME = 'self-organizing-swarm-experiments';
const STORE = 'maps';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Could not open the local map database.'));
  });
}

export async function loadUserMaps(): Promise<ExperimentMap[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    request.onsuccess = () => resolve(request.result as ExperimentMap[]);
    request.onerror = () => reject(new Error('Could not load saved maps.'));
  });
}

export async function saveUserMap(map: ExperimentMap): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE, 'readwrite').objectStore(STORE).put(map);
    request.onsuccess = () => resolve(); request.onerror = () => reject(new Error('Could not save the map.'));
  });
}

export async function deleteUserMap(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE, 'readwrite').objectStore(STORE).delete(id);
    request.onsuccess = () => resolve(); request.onerror = () => reject(new Error('Could not delete the map.'));
  });
}
