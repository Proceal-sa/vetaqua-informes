export interface Finding {
  id: string;
  numero: number;
  texto: string;
  createdAt: number;
}

export interface PhotoItem {
  id: string;
  draftId: string;
  findingId: string;
  dataUrl: string;
  width: number;
  height: number;
  capturedAt: number;
}

export type DraftStatus = 'borrador' | 'pendiente' | 'completado';

export interface NecropsyDraft {
  id: string;
  veterinario: string;
  empresa: string;
  estanque: string;
  especie: string;
  hallazgos: Finding[];
  estado: DraftStatus;
  firestoreDocId?: string;
  textoPulido?: string;
  pdfDescargado?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FirestoreFindingPayload {
  numero: number;
  texto: string;
  cantidadFotos: number;
}

export interface FirestoreInforme {
  id: string;
  veterinario: string;
  empresa: string;
  estanque: string;
  especie: string;
  hallazgos: FirestoreFindingPayload[];
  estado: 'pendiente' | 'completado';
  texto_pulido: string;
  localDraftId: string;
  creadoEnIso?: string;
  completadoEnIso?: string;
}
