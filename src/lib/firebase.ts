import { initializeApp } from 'firebase/app';
import {
  addDoc,
  collection,
  doc,
  getFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import type { FirestoreInforme, NecropsyDraft } from '../types';

const firebaseConfig = {
  apiKey: 'AIzaSyAFdWpekqADmzt2Xz3JIK6EzM5LllNWJlE',
  authDomain: 'vetaqua-informes.firebaseapp.com',
  projectId: 'vetaqua-informes',
  storageBucket: 'vetaqua-informes.firebasestorage.app',
  messagingSenderId: '96671084492',
  appId: '1:96671084492:web:1bf8ca0610043fd2dcf769',
};

const app = initializeApp(firebaseConfig);
export const firestoreDb = getFirestore(app);

const INFORMES_COLLECTION = 'informes';

/**
 * Uploads ONLY the text JSON payload (metadata + numbered findings) to Firestore.
 * Photographs remain strictly local in IndexedDB on the veterinarian's device.
 */
export async function submitInformeToQueue(
  draft: NecropsyDraft,
  photoCountByFindingId: Record<string, number>,
): Promise<string> {
  const payload = {
    veterinario: draft.veterinario.trim(),
    empresa: draft.empresa.trim(),
    estanque: draft.estanque.trim(),
    especie: draft.especie.trim(),
    hallazgos: draft.hallazgos.map((h, idx) => ({
      numero: idx + 1,
      texto: h.texto.trim(),
      cantidadFotos: photoCountByFindingId[h.id] ?? 0,
    })),
    estado: 'pendiente' as const,
    texto_pulido: '',
    localDraftId: draft.id,
    creadoEn: serverTimestamp(),
    creadoEnIso: new Date().toISOString(),
  };

  const docRef = await addDoc(collection(firestoreDb, INFORMES_COLLECTION), payload);
  return docRef.id;
}

/**
 * Listens in real time to a single report document until it becomes 'completado'.
 */
export function subscribeToInforme(
  docId: string,
  onData: (informe: FirestoreInforme | null) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const docRef = doc(firestoreDb, INFORMES_COLLECTION, docId);
  return onSnapshot(
    docRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      const data = snapshot.data();
      onData({
        id: snapshot.id,
        veterinario: String(data.veterinario ?? ''),
        empresa: String(data.empresa ?? ''),
        estanque: String(data.estanque ?? ''),
        especie: String(data.especie ?? ''),
        hallazgos: Array.isArray(data.hallazgos) ? data.hallazgos : [],
        estado: data.estado === 'completado' ? 'completado' : 'pendiente',
        texto_pulido: String(data.texto_pulido ?? ''),
        localDraftId: String(data.localDraftId ?? ''),
        creadoEnIso: typeof data.creadoEnIso === 'string' ? data.creadoEnIso : undefined,
        completadoEnIso: typeof data.completadoEnIso === 'string' ? data.completadoEnIso : undefined,
      });
    },
    (err) => {
      onError?.(err);
    },
  );
}

/**
 * Subscribes in real time to reports by status ('pendiente' or 'completado').
 * Sorted client-side by creadoEnIso to avoid requiring custom composite indexes.
 */
export function subscribeToInformesByStatus(
  estado: 'pendiente' | 'completado',
  onData: (informes: FirestoreInforme[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const q = query(
    collection(firestoreDb, INFORMES_COLLECTION),
    where('estado', '==', estado),
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: FirestoreInforme[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          veterinario: String(data.veterinario ?? ''),
          empresa: String(data.empresa ?? ''),
          estanque: String(data.estanque ?? ''),
          especie: String(data.especie ?? ''),
          hallazgos: Array.isArray(data.hallazgos) ? data.hallazgos : [],
          estado: data.estado === 'completado' ? 'completado' : 'pendiente',
          texto_pulido: String(data.texto_pulido ?? ''),
          localDraftId: String(data.localDraftId ?? ''),
          creadoEnIso: typeof data.creadoEnIso === 'string' ? data.creadoEnIso : undefined,
          completadoEnIso: typeof data.completadoEnIso === 'string' ? data.completadoEnIso : undefined,
        };
      });

      items.sort((a, b) => {
        const timeA = a.creadoEnIso ? Date.parse(a.creadoEnIso) : 0;
        const timeB = b.creadoEnIso ? Date.parse(b.creadoEnIso) : 0;
        return timeB - timeA;
      });

      onData(items);
    },
    (err) => {
      onError?.(err);
    },
  );
}

/**
 * Updates a Firestore report with the polished text and transitions it to 'completado'.
 */
export async function completeInforme(docId: string, textoPulido: string): Promise<void> {
  const docRef = doc(firestoreDb, INFORMES_COLLECTION, docId);
  await updateDoc(docRef, {
    texto_pulido: textoPulido.trim(),
    estado: 'completado',
    completadoEn: serverTimestamp(),
    completadoEnIso: new Date().toISOString(),
  });
}
