import type { NecropsyDraft, PhotoItem } from '../types';

const DB_NAME = 'vetaqua-informes-db';
const DB_VERSION = 1;
const DRAFTS_STORE = 'drafts';
const PHOTOS_STORE = 'photos';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        const draftsStore = db.createObjectStore(DRAFTS_STORE, { keyPath: 'id' });
        draftsStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(PHOTOS_STORE)) {
        const photosStore = db.createObjectStore(PHOTOS_STORE, { keyPath: 'id' });
        photosStore.createIndex('draftId', 'draftId', { unique: false });
        photosStore.createIndex('findingId', 'findingId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('No se pudo abrir IndexedDB'));
    };
  });

  return dbPromise;
}

export async function saveDraft(draft: NecropsyDraft): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DRAFTS_STORE, 'readwrite');
    tx.objectStore(DRAFTS_STORE).put({
      ...draft,
      updatedAt: Date.now(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Error guardando borrador'));
  });
}

export async function getDraft(id: string): Promise<NecropsyDraft | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DRAFTS_STORE, 'readonly');
    const req = tx.objectStore(DRAFTS_STORE).get(id);
    req.onsuccess = () => resolve(req.result as NecropsyDraft | undefined);
    req.onerror = () => reject(req.error ?? new Error('Error leyendo borrador'));
  });
}

export async function getAllDrafts(): Promise<NecropsyDraft[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DRAFTS_STORE, 'readonly');
    const req = tx.objectStore(DRAFTS_STORE).getAll();
    req.onsuccess = () => {
      const list = (req.result as NecropsyDraft[]) ?? [];
      list.sort((a, b) => b.updatedAt - a.updatedAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error ?? new Error('Error listando borradores'));
  });
}

export async function deleteDraft(draftId: string): Promise<void> {
  const db = await openDatabase();
  const photos = await getPhotosByDraft(draftId);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([DRAFTS_STORE, PHOTOS_STORE], 'readwrite');
    tx.objectStore(DRAFTS_STORE).delete(draftId);
    const photosStore = tx.objectStore(PHOTOS_STORE);
    for (const p of photos) {
      photosStore.delete(p.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Error eliminando borrador'));
  });
}

export async function savePhoto(photo: PhotoItem): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PHOTOS_STORE, 'readwrite');
    tx.objectStore(PHOTOS_STORE).put(photo);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Error guardando fotografía en IndexedDB'));
  });
}

export async function getPhotosByDraft(draftId: string): Promise<PhotoItem[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PHOTOS_STORE, 'readonly');
    const index = tx.objectStore(PHOTOS_STORE).index('draftId');
    const req = index.getAll(draftId);
    req.onsuccess = () => {
      const items = (req.result as PhotoItem[]) ?? [];
      items.sort((a, b) => a.capturedAt - b.capturedAt);
      resolve(items);
    };
    req.onerror = () => reject(req.error ?? new Error('Error leyendo fotografías del borrador'));
  });
}

export async function deletePhoto(photoId: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PHOTOS_STORE, 'readwrite');
    tx.objectStore(PHOTOS_STORE).delete(photoId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Error eliminando fotografía'));
  });
}

/**
 * Compresses a captured camera image to a balanced clinical JPEG DataURL
 * so IndexedDB storage stays fast and jsPDF never hits mobile memory limits.
 */
export function compressImageFile(
  file: File,
  maxDimension = 1400,
  quality = 0.82,
): Promise<{ dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen capturada'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagen no compatible'));
      img.onload = () => {
        let targetW = img.naturalWidth || img.width;
        let targetH = img.naturalHeight || img.height;

        if (targetW > maxDimension || targetH > maxDimension) {
          if (targetW >= targetH) {
            targetH = Math.round((targetH * maxDimension) / targetW);
            targetW = maxDimension;
          } else {
            targetW = Math.round((targetW * maxDimension) / targetH);
            targetH = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Contexto canvas no disponible'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve({ dataUrl, width: targetW, height: targetH });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
