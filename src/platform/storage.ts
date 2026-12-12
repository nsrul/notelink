/** IndexedDB is the source of truth. Successful writes mean the transaction committed. */
export const DATABASE_NAME = 'open-notes-v1';
/** The landing page's live demo keeps its own notebook, so nothing a visitor
 *  tries there can reach the notebook at `/app/`. The version rises when the
 *  seed changes, so a returning visitor is handed the new notebook rather
 *  than the old one under the new mockup. */
export const DEMO_DATABASE_NAME = 'open-notes-demo-v2';
let currentName = DATABASE_NAME;
let opening: Promise<IDBDatabase> | undefined;
/** Chooses the notebook this window opens. Called once, before any read, by
 *  a window that is a demo rather than someone's own notebook. */
export function useDatabase(name: string): void {
  if (name === currentName) return;
  opening = undefined;
  currentName = name;
}
export function database(): Promise<IDBDatabase> {
  return opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(currentName, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('records', { keyPath: ['scope', 'collection', 'id'] });
      request.result.createObjectStore('files');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = undefined; };
      resolve(db);
    };
    request.onerror = () => { opening = undefined; reject(request.error); };
    request.onblocked = () => { opening = undefined; reject(new Error('Close other Notes tabs to update local storage.')); };
  });
}
export function requested<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('Local storage transaction failed.'));
    transaction.onerror = () => reject(transaction.error ?? new Error('Local storage is unavailable.'));
  });
}
export type StoredRecord = { scope: string; collection: string; id: string; value: Record<string, unknown> };
const events = new EventTarget();
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('open-notes-changes');
let revision = 0;
/** Rises whenever a write is made or a landed write is announced, so a reader
 *  can tell that what it read may already be out of date. */
export function localRevision(): number { return revision; }
/** A write queued but not necessarily stored yet — enough for a sync that is
 *  about to overwrite what it read to know it must look again. */
export function markLocalWrite(): void { revision += 1; }
channel?.addEventListener('message', () => { revision += 1; events.dispatchEvent(new Event('change')); });
export function changed(): void { revision += 1; events.dispatchEvent(new Event('change')); channel?.postMessage('change'); }
export function onChange(listener: () => void): () => void {
  events.addEventListener('change', listener);
  return () => events.removeEventListener('change', listener);
}
export async function readRecords(): Promise<StoredRecord[]> {
  const db = await database();
  return requested(db.transaction('records').objectStore('records').getAll());
}
export interface StoredFile { key: string; blob: Blob }
export async function readFiles(): Promise<StoredFile[]> {
  const db = await database();
  const transaction = db.transaction('files');
  const done = committed(transaction);
  const store = transaction.objectStore('files');
  const [keys, blobs] = await Promise.all([
    requested(store.getAllKeys()),
    requested(store.getAll()) as Promise<Blob[]>,
  ]);
  await done;
  return keys.map((key, index) => ({ key: String(key), blob: blobs[index]! }));
}
export interface LocalEdits {
  recordPuts?: StoredRecord[];
  recordDeletes?: { scope: string; collection: string; id: string }[];
  filePuts?: StoredFile[];
  fileDeletes?: string[];
}
/** Applies a batch of local writes, then tells every open notebook once. */
export async function commitLocalEdits(edits: LocalEdits): Promise<void> {
  const recordPuts = edits.recordPuts ?? [];
  const recordDeletes = edits.recordDeletes ?? [];
  const filePuts = edits.filePuts ?? [];
  const fileDeletes = edits.fileDeletes ?? [];
  if (!recordPuts.length && !recordDeletes.length && !filePuts.length && !fileDeletes.length) return;
  const db = await database();
  const transaction = db.transaction(['records', 'files'], 'readwrite');
  const done = committed(transaction);
  const records = transaction.objectStore('records');
  const files = transaction.objectStore('files');
  recordPuts.forEach(row => records.put(row));
  recordDeletes.forEach(key => records.delete([key.scope, key.collection, key.id]));
  filePuts.forEach(file => files.put(file.blob, file.key));
  fileDeletes.forEach(key => files.delete(key));
  await done;
  changed();
}
export function mergePatch(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const next = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key];
    else if (typeof value === 'object' && !Array.isArray(value)) {
      const current = next[key];
      next[key] = mergePatch(current && typeof current === 'object' && !Array.isArray(current) ? current as Record<string, unknown> : {}, value as Record<string, unknown>);
    } else next[key] = value;
  }
  return next;
}
