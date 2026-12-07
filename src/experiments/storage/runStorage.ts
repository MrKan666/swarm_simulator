import type { ExperimentCampaign, StoredExperimentRun } from '../types/experiment';

const DB_NAME = 'self-organizing-swarm-results';
const STORE = 'runs';
const CAMPAIGN_STORE = 'campaigns';
const RECORDING_STORE = 'recordings';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 3);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' });
      if (!request.result.objectStoreNames.contains(CAMPAIGN_STORE)) request.result.createObjectStore(CAMPAIGN_STORE, { keyPath: 'id' });
      if (!request.result.objectStoreNames.contains(RECORDING_STORE)) request.result.createObjectStore(RECORDING_STORE, { keyPath: 'runId' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Could not open experiment results database.'));
  });
}

export async function saveRunRecording(runId: string, blob: Blob): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(RECORDING_STORE, 'readwrite');
    transaction.objectStore(RECORDING_STORE).put({ runId, blob, size: blob.size, type: blob.type, createdAt: new Date().toISOString() });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(new Error('Could not save experiment recording.'));
  });
  db.close();
}

export async function loadRunRecording(runId: string): Promise<Blob | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(RECORDING_STORE, 'readonly').objectStore(RECORDING_STORE).get(runId);
    request.onsuccess = () => { db.close(); resolve((request.result as { blob?: Blob } | undefined)?.blob ?? null); };
    request.onerror = () => reject(new Error('Could not load experiment recording.'));
  });
}

export async function saveCampaign(campaign: ExperimentCampaign): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(CAMPAIGN_STORE, 'readwrite');
    transaction.objectStore(CAMPAIGN_STORE).put(campaign);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(new Error('Could not save campaign.'));
  });
  db.close();
}

export async function loadCampaigns(): Promise<ExperimentCampaign[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(CAMPAIGN_STORE, 'readonly').objectStore(CAMPAIGN_STORE).getAll();
    request.onsuccess = () => { db.close(); resolve((request.result as ExperimentCampaign[]).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))); };
    request.onerror = () => reject(new Error('Could not load campaigns.'));
  });
}

export async function saveExperimentRun(run: StoredExperimentRun): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite');
    transaction.objectStore(STORE).put(run);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(new Error('Could not save experiment result.'));
  });
  db.close();
}

export async function loadExperimentRuns(): Promise<StoredExperimentRun[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    request.onsuccess = () => { db.close(); resolve((request.result as StoredExperimentRun[]).sort((a, b) => b.provenance.createdAt.localeCompare(a.provenance.createdAt))); };
    request.onerror = () => reject(new Error('Could not load experiment results.'));
  });
}
