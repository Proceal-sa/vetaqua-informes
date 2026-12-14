import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  FileText,
  Fish,
  FolderClock,
  Loader2,
  Lock,
  Mic,
  MicOff,
  Plus,
  Send,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  compressImageFile,
  deleteDraft,
  deletePhoto,
  generateId,
  getAllDrafts,
  getPhotosByDraft,
  saveDraft,
  savePhoto,
} from '../lib/db';
import { submitInformeToQueue, subscribeToInforme } from '../lib/firebase';
import { generateAndDownloadNecropsyPdf } from '../lib/pdfGenerator';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useSpeechRecognition } from '../hooks/useSpeechRecognition';
import type { Finding, NecropsyDraft, PhotoItem } from '../types';

const VET_NAME_STORAGE_KEY = 'vetaqua_veterinario_nombre';
const SPECIES_PRESETS = ['Tilapia roja', 'Tilapia nilótica', 'Trucha arcoíris', 'Cachama', 'Camarón'];

type ScreenView = 'setup' | 'call' | 'waiting';

function formatShortDate(timestamp: number): string {
  return new Date(timestamp).toLocaleString('es-CO', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function VeterinarioPage() {
  const isOnline = useOnlineStatus();

  const [screen, setScreen] = useState<ScreenView>('setup');

  // Pre-call form state
  const [veterinario, setVeterinario] = useState<string>(() => {
    try {
      return localStorage.getItem(VET_NAME_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [empresa, setEmpresa] = useState('');
  const [estanque, setEstanque] = useState('');
  const [especie, setEspecie] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Drafts & active necropsy state
  const [drafts, setDrafts] = useState<NecropsyDraft[]>([]);
  const [activeDraft, setActiveDraft] = useState<NecropsyDraft | null>(null);
  const [activePhotos, setActivePhotos] = useState<PhotoItem[]>([]);

  // UI helpers
  const [manualFindingText, setManualFindingText] = useState('');
  const [editingFindingId, setEditingFindingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [previewPhoto, setPreviewPhoto] = useState<PhotoItem | null>(null);
  const [voiceCameraBanner, setVoiceCameraBanner] = useState(false);
  const [isCompressingPhoto, setIsCompressingPhoto] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusToast, setStatusToast] = useState<{ type: 'info' | 'error' | 'success'; message: string } | null>(null);
  const [downloadedFileName, setDownloadedFileName] = useState<string | null>(null);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const targetFindingIdRef = useRef<string | null>(null);
  const activeDraftRef = useRef<NecropsyDraft | null>(null);
  const autoDownloadedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    activeDraftRef.current = activeDraft;
  }, [activeDraft]);

  const showToast = useCallback((type: 'info' | 'error' | 'success', message: string) => {
    setStatusToast({ type, message });
    window.setTimeout(() => {
      setStatusToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  }, []);

  // Persist veterinarian name in localStorage automatically
  useEffect(() => {
    try {
      if (veterinario.trim()) {
        localStorage.setItem(VET_NAME_STORAGE_KEY, veterinario);
      }
    } catch {
      // Ignore storage quota issues
    }
  }, [veterinario]);

  // Load saved drafts from IndexedDB
  const refreshDrafts = useCallback(async () => {
    try {
      const list = await getAllDrafts();
      setDrafts(list);
    } catch (err) {
      console.error('Error loading drafts from IndexedDB:', err);
    }
  }, []);

  useEffect(() => {
    void refreshDrafts();
  }, [refreshDrafts]);

  // Helper to persist active draft updates to IndexedDB immediately
  const updateActiveDraft = useCallback(
    async (updater: (current: NecropsyDraft) => NecropsyDraft) => {
      const current = activeDraftRef.current;
      if (!current) return null;
      const updated: NecropsyDraft = {
        ...updater(current),
        updatedAt: Date.now(),
      };
      activeDraftRef.current = updated;
      setActiveDraft(updated);
      await saveDraft(updated);
      await refreshDrafts();
      return updated;
    },
    [refreshDrafts],
  );

  // Add a new numbered finding
  const appendFinding = useCallback(
    async (rawText: string): Promise<Finding | null> => {
      const clean = rawText.trim();
      if (!clean || !activeDraftRef.current) return null;

      let createdFinding: Finding | null = null;
      await updateActiveDraft((curr) => {
        const nextNum = curr.hallazgos.length + 1;
        createdFinding = {
          id: generateId(),
          numero: nextNum,
          texto: clean,
          createdAt: Date.now(),
        };
        return {
          ...curr,
          hallazgos: [...curr.hallazgos, createdFinding],
        };
      });
      return createdFinding;
    },
    [updateActiveDraft],
  );

  // Trigger rear camera for a specific finding (or the latest finding)
  const triggerCameraForFinding = useCallback(
    async (specificFindingId?: string, fromVoiceCommand = false) => {
      const curr = activeDraftRef.current;
      if (!curr) return;

      let findingId: string | null =
        specificFindingId ?? curr.hallazgos[curr.hallazgos.length - 1]?.id ?? null;

      // If no finding exists yet, auto-create Finding #1 so the photo is always linked
      if (!findingId) {
        const created = await appendFinding('Hallazgo fotográfico (editar descripción)');
        findingId = created?.id ?? null;
      }

      targetFindingIdRef.current = findingId;

      if (fromVoiceCommand) {
        setVoiceCameraBanner(true);
      }

      if (cameraInputRef.current) {
        cameraInputRef.current.value = '';
        try {
          cameraInputRef.current.click();
        } catch {
          // On browsers that block async voice-triggered file input click, the banner remains visible
        }
      }
    },
    [appendFinding],
  );

  // Web Speech API hook (es-CO)
  const speech = useSpeechRecognition({
    lang: 'es-CO',
    onFinalFinding: (text) => {
      void appendFinding(text);
    },
    onPhotoCommand: () => {
      void triggerCameraForFinding(undefined, true);
    },
  });

  // Stop speech whenever leaving the active call screen
  useEffect(() => {
    if (screen !== 'call' && speech.isListening) {
      speech.stop();
    }
  }, [screen, speech]);

  // Handle captured image file from rear camera
  const handleCameraFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    setVoiceCameraBanner(false);
    if (!file || !activeDraftRef.current) return;

    const draftId = activeDraftRef.current.id;
    let findingId: string | undefined =
      targetFindingIdRef.current ??
      activeDraftRef.current.hallazgos[activeDraftRef.current.hallazgos.length - 1]?.id;

    if (!findingId) {
      const created = await appendFinding('Hallazgo fotográfico (editar descripción)');
      findingId = created?.id;
    }
    if (!findingId) return;

    setIsCompressingPhoto(true);
    try {
      const { dataUrl, width, height } = await compressImageFile(file);
      const photo: PhotoItem = {
        id: generateId(),
        draftId,
        findingId,
        dataUrl,
        width,
        height,
        capturedAt: Date.now(),
      };
      await savePhoto(photo);
      setActivePhotos((prev) => [...prev, photo]);
      const findingNum =
        activeDraftRef.current.hallazgos.findIndex((h) => h.id === findingId) + 1;
      showToast('success', `Foto guardada localmente en Hallazgo #${findingNum || 1}`);
    } catch (err) {
      console.error(err);
      showToast('error', 'No se pudo procesar la fotografía. Intenta de nuevo.');
    } finally {
      setIsCompressingPhoto(false);
      if (cameraInputRef.current) {
        cameraInputRef.current.value = '';
      }
    }
  };

  // Start a brand-new necropsy session from the Pre-call form
  const handleStartCall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!veterinario.trim()) {
      setFormError('Ingresa el Nombre del Veterinario para continuar.');
      return;
    }
    if (!empresa.trim()) {
      setFormError('Ingresa la Empresa / Piscícola Destino.');
      return;
    }

    setFormError(null);
    try {
      localStorage.setItem(VET_NAME_STORAGE_KEY, veterinario.trim());
    } catch {
      // Ignore
    }

    const newDraft: NecropsyDraft = {
      id: generateId(),
      veterinario: veterinario.trim(),
      empresa: empresa.trim(),
      estanque: estanque.trim(),
      especie: especie.trim(),
      hallazgos: [],
      estado: 'borrador',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    await saveDraft(newDraft);
    activeDraftRef.current = newDraft;
    setActiveDraft(newDraft);
    setActivePhotos([]);
    await refreshDrafts();
    setScreen('call');
  };

  // Open an existing draft from IndexedDB
  const handleOpenDraft = async (draft: NecropsyDraft) => {
    const photos = await getPhotosByDraft(draft.id);
    activeDraftRef.current = draft;
    setActiveDraft(draft);
    setActivePhotos(photos);
    setDownloadedFileName(null);

    if (draft.estado === 'pendiente' || draft.estado === 'completado') {
      setScreen('waiting');
    } else {
      setScreen('call');
    }
  };

  const handleDeleteDraft = async (draftId: string) => {
    await deleteDraft(draftId);
    if (activeDraft?.id === draftId) {
      setActiveDraft(null);
      setActivePhotos([]);
      setScreen('setup');
    }
    await refreshDrafts();
    showToast('info', 'Borrador eliminado del dispositivo.');
  };

  const handleDeleteFinding = async (findingId: string) => {
    // Delete photos linked to this finding
    const linked = activePhotos.filter((p) => p.findingId === findingId);
    for (const p of linked) {
      await deletePhoto(p.id);
    }
    setActivePhotos((prev) => prev.filter((p) => p.findingId !== findingId));

    await updateActiveDraft((curr) => {
      const remaining = curr.hallazgos
        .filter((h) => h.id !== findingId)
        .map((h, idx) => ({ ...h, numero: idx + 1 }));
      return { ...curr, hallazgos: remaining };
    });
  };

  const handleSaveFindingEdit = async (findingId: string) => {
    const clean = editingText.trim();
    if (!clean) return;
    await updateActiveDraft((curr) => ({
      ...curr,
      hallazgos: curr.hallazgos.map((h) => (h.id === findingId ? { ...h, texto: clean } : h)),
    }));
    setEditingFindingId(null);
    setEditingText('');
  };

  const handleDeletePhoto = async (photoId: string) => {
    await deletePhoto(photoId);
    setActivePhotos((prev) => prev.filter((p) => p.id !== photoId));
    if (previewPhoto?.id === photoId) {
      setPreviewPhoto(null);
    }
  };

  const handleAddManualFinding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualFindingText.trim()) return;
    await appendFinding(manualFindingText);
    setManualFindingText('');
  };

  // Submit ONLY JSON text to Firebase Firestore queue
  const handleRequestRedaction = async (draftToSubmit?: NecropsyDraft) => {
    const targetDraft = draftToSubmit ?? activeDraft;
    if (!targetDraft) return;

    if (speech.isListening) {
      speech.stop();
    }

    if (targetDraft.hallazgos.length === 0) {
      showToast('error', 'Dicta o agrega al menos un hallazgo antes de enviar.');
      return;
    }

    if (!isOnline) {
      await saveDraft({ ...targetDraft, estado: 'borrador', updatedAt: Date.now() });
      await refreshDrafts();
      showToast(
        'info',
        'Sin señal en la piscícola. Tu necropsia quedó guardada en "Borradores Pendientes" con todas sus fotos.',
      );
      setScreen('setup');
      return;
    }

    setIsSubmitting(true);
    try {
      const photos =
        draftToSubmit && draftToSubmit.id !== activeDraft?.id
          ? await getPhotosByDraft(draftToSubmit.id)
          : activePhotos;

      const photoCounts: Record<string, number> = {};
      for (const p of photos) {
        photoCounts[p.findingId] = (photoCounts[p.findingId] ?? 0) + 1;
      }

      const firestoreDocId = await submitInformeToQueue(targetDraft, photoCounts);

      const updated: NecropsyDraft = {
        ...targetDraft,
        estado: 'pendiente',
        firestoreDocId,
        updatedAt: Date.now(),
      };

      await saveDraft(updated);
      activeDraftRef.current = updated;
      setActiveDraft(updated);
      setActivePhotos(photos);
      setDownloadedFileName(null);
      await refreshDrafts();
      setScreen('waiting');
    } catch (err) {
      console.error('Error uploading to Firebase:', err);
      showToast(
        'error',
        'No se pudo conectar a Firebase. El caso sigue seguro en Borradores Pendientes.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // Real-time Firestore listener on Waiting Screen -> Auto-generates & downloads B&W PDF
  useEffect(() => {
    if (screen !== 'waiting' || !activeDraft?.firestoreDocId) return;

    const docId = activeDraft.firestoreDocId;
    const unsubscribe = subscribeToInforme(
      docId,
      async (remoteInforme) => {
        if (!remoteInforme) return;

        if (remoteInforme.estado === 'completado' && remoteInforme.texto_pulido.trim()) {
          const currentDraft = activeDraftRef.current;
          if (!currentDraft) return;

          const alreadyCompleted =
            currentDraft.estado === 'completado' &&
            currentDraft.textoPulido === remoteInforme.texto_pulido;

          const updatedDraft: NecropsyDraft = {
            ...currentDraft,
            estado: 'completado',
            textoPulido: remoteInforme.texto_pulido,
            pdfDescargado: true,
            updatedAt: Date.now(),
          };

          if (!alreadyCompleted) {
            activeDraftRef.current = updatedDraft;
            setActiveDraft(updatedDraft);
            await saveDraft(updatedDraft);
            await refreshDrafts();
          }

          // Trigger automatic PDF download once per completed document
          if (!autoDownloadedIdsRef.current.has(docId)) {
            autoDownloadedIdsRef.current.add(docId);
            const photos = await getPhotosByDraft(updatedDraft.id);
            setActivePhotos(photos);
            const fileName = generateAndDownloadNecropsyPdf(
              updatedDraft,
              remoteInforme.texto_pulido,
              photos,
            );
            setDownloadedFileName(fileName);
            showToast('success', '¡Informe listo! PDF en blanco y negro descargado automáticamente.');
          }
        }
      },
      (err) => {
        console.error('Firestore snapshot error:', err);
        showToast('error', 'Error escuchando estado en tiempo real. Verifica tu conexión.');
      },
    );

    return () => unsubscribe();
  }, [screen, activeDraft?.firestoreDocId, refreshDrafts, showToast]);

  const handleManualPdfDownload = async (draftToDownload?: NecropsyDraft) => {
    const target = draftToDownload ?? activeDraft;
    if (!target || !target.textoPulido) return;
    const photos = await getPhotosByDraft(target.id);
    const fileName = generateAndDownloadNecropsyPdf(target, target.textoPulido, photos);
    setDownloadedFileName(fileName);
    showToast('success', `PDF generado: ${fileName}`);
  };

  const photosByFindingId = useMemo(() => {
    const map: Record<string, PhotoItem[]> = {};
    for (const p of activePhotos) {
      if (!map[p.findingId]) map[p.findingId] = [];
      map[p.findingId].push(p);
    }
    return map;
  }, [activePhotos]);

  const pendingDraftsCount = drafts.filter((d) => d.estado !== 'completado').length;

  return (
    <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex flex-col">
      {/* Hidden native rear camera input */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleCameraFileChange}
      />

      {/* Top App Bar (iOS safe-area aware) */}
      <header className="sticky top-0 z-30 bg-[#0b2538] text-white shadow-md pt-[env(safe-area-inset-top)]">
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {screen !== 'setup' ? (
              <button
                type="button"
                onClick={() => {
                  if (speech.isListening) speech.stop();
                  setScreen('setup');
                }}
                className="p-1.5 -ml-1.5 rounded-lg hover:bg-white/10 active:bg-white/20 transition"
                aria-label="Volver al inicio"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            ) : (
              <div className="w-8 h-8 rounded-lg bg-teal-500/20 border border-teal-400/30 flex items-center justify-center shrink-0">
                <Fish className="w-5 h-5 text-teal-300" />
              </div>
            )}
            <div className="min-w-0">
              <h1 className="text-[15px] font-bold tracking-tight whitespace-nowrap">VetAqua Informes</h1>
              <p className="text-[10px] text-teal-200/90 leading-tight whitespace-nowrap">
                Necropsia Acuícola · Offline-First
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap ${
                isOnline
                  ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30'
                  : 'bg-amber-500/25 text-amber-200 border border-amber-400/40'
              }`}
            >
              {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              {isOnline ? 'En línea' : 'Sin señal'}
            </span>
          </div>
        </div>
      </header>

      {/* Toast Notification */}
      {statusToast && (
        <div className="fixed top-[calc(4.25rem+env(safe-area-inset-top))] left-0 right-0 z-50 px-4 pointer-events-none">
          <div
            className={`max-w-lg mx-auto rounded-xl px-4 py-3 shadow-lg text-sm font-medium flex items-center gap-2.5 pointer-events-auto border ${
              statusToast.type === 'error'
                ? 'bg-red-50 text-red-900 border-red-200'
                : statusToast.type === 'success'
                  ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                  : 'bg-slate-900 text-white border-slate-700'
            }`}
          >
            {statusToast.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
            ) : statusToast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <Clock className="w-4 h-4 shrink-0 text-teal-300" />
            )}
            <span className="flex-1">{statusToast.message}</span>
            <button
              type="button"
              onClick={() => setStatusToast(null)}
              className="p-0.5 opacity-70 hover:opacity-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content Container */}
      <main className="flex-1 max-w-lg w-full mx-auto px-4 py-5 pb-36">
        {/* ================= SCREEN 1: PRE-CALL SETUP & DRAFTS ================= */}
        {screen === 'setup' && (
          <div className="space-y-6">
            {!isOnline && (
              <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3.5 flex items-start gap-3">
                <WifiOff className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-900 leading-relaxed">
                  <p className="font-bold text-sm">Modo Offline Activo</p>
                  <p>
                    Puedes registrar hallazgos y tomar fotografías sin conexión. Todo se guardará
                    en <strong>Borradores Pendientes</strong> dentro de tu celular.
                  </p>
                </div>
              </div>
            )}

            {/* Pre-call Form Card */}
            <section className="bg-white rounded-2xl shadow-sm border border-slate-200/80 p-5">
              <div className="mb-4">
                <span className="inline-block text-[11px] font-bold uppercase tracking-wider text-teal-700 bg-teal-50 px-2.5 py-0.5 rounded-full mb-1.5">
                  Nueva Necropsia
                </span>
                <h2 className="text-xl font-bold text-slate-900">Datos previos a la llamada</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Completa los datos básicos del caso para iniciar el dictado interactivo.
                </p>
              </div>

              <form onSubmit={handleStartCall} className="space-y-4">
                <div>
                  <label
                    htmlFor="veterinario"
                    className="block text-sm font-semibold text-slate-800 mb-1"
                  >
                    Nombre del Veterinario <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="veterinario"
                    type="text"
                    required
                    value={veterinario}
                    onChange={(e) => setVeterinario(e.target.value)}
                    placeholder="Ej. Dr. Carlos Mendoza"
                    className="w-full rounded-xl border border-slate-300 bg-slate-50/70 px-3.5 py-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Se guarda automáticamente en este dispositivo para futuros informes.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="empresa"
                    className="block text-sm font-semibold text-slate-800 mb-1"
                  >
                    Empresa / Piscícola Destino <span className="text-red-600">*</span>
                  </label>
                  <input
                    id="empresa"
                    type="text"
                    required
                    value={empresa}
                    onChange={(e) => setEmpresa(e.target.value)}
                    placeholder="Ej. Piscícola El Paraíso S.A.S."
                    className="w-full rounded-xl border border-slate-300 bg-slate-50/70 px-3.5 py-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="estanque"
                      className="block text-sm font-semibold text-slate-800 mb-1"
                    >
                      Estanque / Lote <span className="text-slate-400 font-normal">(opcional)</span>
                    </label>
                    <input
                      id="estanque"
                      type="text"
                      value={estanque}
                      onChange={(e) => setEstanque(e.target.value)}
                      placeholder="Ej. Estanque 4 - Lote B"
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/70 px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="especie"
                      className="block text-sm font-semibold text-slate-800 mb-1"
                    >
                      Especie <span className="text-slate-400 font-normal">(opcional)</span>
                    </label>
                    <input
                      id="especie"
                      type="text"
                      value={especie}
                      onChange={(e) => setEspecie(e.target.value)}
                      placeholder="Ej. Tilapia roja"
                      className="w-full rounded-xl border border-slate-300 bg-slate-50/70 px-3.5 py-2.5 text-base text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                </div>

                {/* Quick species chips */}
                <div className="flex flex-wrap gap-1.5">
                  {SPECIES_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setEspecie(preset)}
                      className={`text-xs px-2.5 py-1 rounded-full border transition ${
                        especie === preset
                          ? 'bg-teal-700 text-white border-teal-700 font-semibold'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                {formError && (
                  <p className="text-sm text-red-600 font-medium flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    {formError}
                  </p>
                )}

                <button
                  type="submit"
                  className="w-full py-4 px-5 rounded-2xl bg-[#0b2538] hover:bg-[#123854] active:scale-[0.99] text-white font-bold text-base shadow-md flex items-center justify-center gap-2.5 transition"
                >
                  <Mic className="w-5 h-5 text-teal-300" />
                  <span>Iniciar Llamada de Necropsia</span>
                </button>
              </form>
            </section>

            {/* Saved Drafts & Pending Queue (IndexedDB) */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold uppercase tracking-wider text-slate-600 flex items-center gap-2">
                  <FolderClock className="w-4 h-4 text-teal-700" />
                  <span>Borradores Pendientes e Informes</span>
                </h3>
                {pendingDraftsCount > 0 && (
                  <span className="shrink-0 whitespace-nowrap text-xs font-bold bg-amber-100 text-amber-800 px-2.5 py-0.5 rounded-full">
                    {pendingDraftsCount} {pendingDraftsCount === 1 ? 'activo' : 'activos'}
                  </span>
                )}
              </div>

              {drafts.length === 0 ? (
                <div className="bg-white/70 border border-dashed border-slate-300 rounded-2xl p-6 text-center text-sm text-slate-500">
                  No tienes borradores guardados todavía. Los casos que inicies se guardarán aquí
                  automáticamente (incluso sin internet).
                </div>
              ) : (
                <div className="space-y-3">
                  {drafts.map((draft) => (
                    <div
                      key={draft.id}
                      className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h4 className="font-bold text-slate-900 truncate">{draft.empresa}</h4>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {draft.especie || 'Especie sin definir'}
                            {draft.estanque ? ` · ${draft.estanque}` : ''} ·{' '}
                            {formatShortDate(draft.updatedAt)}
                          </p>
                        </div>

                        <span
                          className={`shrink-0 text-[11px] font-bold uppercase px-2.5 py-1 rounded-full ${
                            draft.estado === 'completado'
                              ? 'bg-emerald-100 text-emerald-800'
                              : draft.estado === 'pendiente'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {draft.estado === 'completado'
                            ? 'Completado'
                            : draft.estado === 'pendiente'
                              ? 'En espera'
                              : 'Borrador'}
                        </span>
                      </div>

                      <div className="text-xs text-slate-600 flex items-center gap-3">
                        <span>
                          <strong>{draft.hallazgos.length}</strong>{' '}
                          {draft.hallazgos.length === 1 ? 'hallazgo' : 'hallazgos'}
                        </span>
                        <span>·</span>
                        <span className="truncate">{draft.veterinario}</span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {draft.estado === 'borrador' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleOpenDraft(draft)}
                              className="flex-1 py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-900 text-xs font-bold transition"
                            >
                              Continuar dictado
                            </button>
                            <button
                              type="button"
                              disabled={!isOnline || draft.hallazgos.length === 0 || isSubmitting}
                              onClick={() => void handleRequestRedaction(draft)}
                              className="flex-1 py-2.5 px-3 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition"
                            >
                              <Send className="w-3.5 h-3.5" />
                              <span>Enviar a redacción</span>
                            </button>
                          </>
                        )}

                        {draft.estado === 'pendiente' && (
                          <button
                            type="button"
                            onClick={() => void handleOpenDraft(draft)}
                            className="flex-1 py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition"
                          >
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Ver espera en tiempo real</span>
                          </button>
                        )}

                        {draft.estado === 'completado' && (
                          <button
                            type="button"
                            onClick={() => void handleManualPdfDownload(draft)}
                            className="flex-1 py-2.5 px-3 rounded-xl bg-[#0b2538] hover:bg-[#143a56] text-white text-xs font-bold flex items-center justify-center gap-1.5 transition"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Descargar PDF (B/N)</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleDeleteDraft(draft.id)}
                          className="p-2.5 rounded-xl border border-slate-200 text-slate-500 hover:text-red-600 hover:border-red-200 hover:bg-red-50 transition"
                          aria-label="Eliminar borrador"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================= SCREEN 2: INTERACTIVE NECROPSY CALL ================= */}
        {screen === 'call' && activeDraft && (
          <div className="space-y-4">
            {/* Case Summary Strip */}
            <div className="bg-white rounded-2xl border border-slate-200 px-4 py-3 flex items-center justify-between gap-2 shadow-xs">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 truncate">{activeDraft.empresa}</p>
                <p className="text-xs text-slate-500 truncate">
                  {activeDraft.veterinario}
                  {activeDraft.estanque ? ` · ${activeDraft.estanque}` : ''}
                  {activeDraft.especie ? ` · ${activeDraft.especie}` : ''}
                </p>
              </div>
              <span className="shrink-0 text-[11px] font-semibold text-teal-700 bg-teal-50 border border-teal-200 px-2.5 py-1 rounded-full">
                Guardado local
              </span>
            </div>

            {/* Voice-triggered camera fallback banner */}
            {voiceCameraBanner && (
              <button
                type="button"
                onClick={() => {
                  if (cameraInputRef.current) {
                    cameraInputRef.current.value = '';
                    cameraInputRef.current.click();
                  }
                }}
                className="w-full rounded-2xl bg-amber-500 hover:bg-amber-600 text-white p-4 shadow-md flex items-center justify-between gap-3 text-left animate-pulse"
              >
                <div className="flex items-center gap-3">
                  <Camera className="w-7 h-7 shrink-0" />
                  <div>
                    <p className="font-bold text-sm">Comando &quot;Tomar foto&quot; detectado</p>
                    <p className="text-xs text-amber-50">
                      Toca aquí si tu navegador no abrió la cámara trasera automáticamente.
                    </p>
                  </div>
                </div>
                <X
                  className="w-5 h-5 shrink-0"
                  onClick={(e) => {
                    e.stopPropagation();
                    setVoiceCameraBanner(false);
                  }}
                />
              </button>
            )}

            {/* Primary Giant Controls: Microphone + Rear Camera */}
            <section className="bg-white rounded-3xl border border-slate-200 shadow-sm p-5 space-y-4">
              <div className="grid grid-cols-1 gap-3">
                {/* Giant Microphone Button */}
                <button
                  type="button"
                  onClick={speech.toggle}
                  className={`w-full py-6 px-5 rounded-2xl font-bold text-lg shadow-md flex flex-col items-center justify-center gap-2 transition active:scale-[0.98] ${
                    speech.isListening
                      ? 'bg-red-600 hover:bg-red-700 text-white ring-4 ring-red-200'
                      : 'bg-[#0b2538] hover:bg-[#133b57] text-white'
                  }`}
                >
                  <div
                    className={`w-16 h-16 rounded-full flex items-center justify-center ${
                      speech.isListening ? 'bg-white/20 animate-pulse' : 'bg-teal-500/20'
                    }`}
                  >
                    {speech.isListening ? (
                      <MicOff className="w-9 h-9 text-white" />
                    ) : (
                      <Mic className="w-9 h-9 text-teal-300" />
                    )}
                  </div>
                  <span>
                    {speech.isListening
                      ? 'Escuchando (es-CO)... Toca para pausar'
                      : 'Activar Micrófono (Dictar Hallazgo)'}
                  </span>
                  <span className="text-xs font-normal opacity-85">
                    Cada pausa crea una tarjeta numerada · Di &quot;Tomar foto&quot; para cámara
                  </span>
                </button>

                {/* Live interim speech transcription */}
                {speech.isListening && (
                  <div className="rounded-xl bg-slate-900 text-teal-200 px-4 py-3 text-sm min-h-12 flex items-center gap-2.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-ping shrink-0" />
                    <span className="italic">
                      {speech.interimText
                        ? `"${speech.interimText}"`
                        : 'Habla ahora... al hacer una pausa se guardará el hallazgo.'}
                    </span>
                  </div>
                )}

                {speech.errorMessage && (
                  <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                    <span className="flex-1">{speech.errorMessage}</span>
                    <button type="button" onClick={speech.clearError}>
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {/* Giant Camera Button */}
                <button
                  type="button"
                  disabled={isCompressingPhoto}
                  onClick={() => void triggerCameraForFinding(undefined, false)}
                  className="w-full py-5 px-5 rounded-2xl bg-teal-600 hover:bg-teal-700 active:scale-[0.98] disabled:opacity-60 text-white font-bold text-base shadow-sm flex items-center justify-center gap-3 transition"
                >
                  {isCompressingPhoto ? (
                    <Loader2 className="w-7 h-7 animate-spin" />
                  ) : (
                    <Camera className="w-7 h-7" />
                  )}
                  <div className="text-left">
                    <div className="leading-tight">
                      {isCompressingPhoto ? 'Guardando fotografía...' : 'Tomar Foto (Cámara Trasera)'}
                    </div>
                    <div className="text-xs font-normal text-teal-100">
                      Se vincula localmente al{' '}
                      {activeDraft.hallazgos.length > 0
                        ? `Hallazgo #${activeDraft.hallazgos.length}`
                        : 'Hallazgo #1'}
                    </div>
                  </div>
                </button>
              </div>
            </section>

            {/* Manual Finding Quick Entry */}
            <form onSubmit={handleAddManualFinding} className="flex gap-2">
              <input
                type="text"
                value={manualFindingText}
                onChange={(e) => setManualFindingText(e.target.value)}
                placeholder="O escribe un hallazgo manualmente..."
                className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              />
              <button
                type="submit"
                disabled={!manualFindingText.trim()}
                className="px-4 rounded-xl bg-slate-800 hover:bg-slate-900 disabled:bg-slate-300 text-white font-bold text-sm flex items-center gap-1 transition"
                aria-label="Agregar hallazgo"
              >
                <Plus className="w-4 h-4" />
                <span>Agregar</span>
              </button>
            </form>

            {/* Numbered Findings List */}
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                  Hallazgos dictados ({activeDraft.hallazgos.length})
                </h3>
                <span className="text-xs text-slate-500">
                  {activePhotos.length} {activePhotos.length === 1 ? 'foto local' : 'fotos locales'}
                </span>
              </div>

              {activeDraft.hallazgos.length === 0 ? (
                <div className="bg-white/70 border border-dashed border-slate-300 rounded-2xl p-6 text-center text-sm text-slate-500">
                  Activa el micrófono y describe lo que observas en la necropsia. Cada pausa creará
                  una tarjeta numerada automáticamente.
                </div>
              ) : (
                <div className="space-y-3">
                  {activeDraft.hallazgos.map((finding, idx) => {
                    const num = idx + 1;
                    const linkedPhotos = photosByFindingId[finding.id] ?? [];
                    const isEditing = editingFindingId === finding.id;

                    return (
                      <article
                        key={finding.id}
                        className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-lg bg-[#0b2538] text-white text-xs font-bold">
                            Hallazgo #{num}
                          </span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void triggerCameraForFinding(finding.id, false)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 text-xs font-semibold transition"
                              title={`Adjuntar foto al hallazgo #${num}`}
                            >
                              <Camera className="w-3.5 h-3.5" />
                              <span>Foto</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingFindingId(finding.id);
                                setEditingText(finding.texto);
                              }}
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition"
                              aria-label="Editar hallazgo"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteFinding(finding.id)}
                              className="p-1.5 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600 transition"
                              aria-label="Eliminar hallazgo"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {isEditing ? (
                          <div className="space-y-2">
                            <textarea
                              value={editingText}
                              onChange={(e) => setEditingText(e.target.value)}
                              rows={3}
                              className="w-full rounded-xl border border-teal-500 p-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingFindingId(null)}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleSaveFindingEdit(finding.id)}
                                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-teal-700 text-white hover:bg-teal-800"
                              >
                                Guardar cambio
                              </button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                            {finding.texto}
                          </p>
                        )}

                        {/* Local IndexedDB photo thumbnails for this finding */}
                        {linkedPhotos.length > 0 && (
                          <div className="pt-1">
                            <p className="text-[11px] font-semibold text-slate-500 mb-2">
                              Evidencia local ({linkedPhotos.length}{' '}
                              {linkedPhotos.length === 1 ? 'foto' : 'fotos'} en IndexedDB):
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {linkedPhotos.map((photo, pIdx) => (
                                <div
                                  key={photo.id}
                                  className="relative w-20 h-20 rounded-xl overflow-hidden border border-slate-200 bg-slate-100"
                                >
                                  <img
                                    src={photo.dataUrl}
                                    alt={`Hallazgo ${num} foto ${pIdx + 1}`}
                                    onClick={() => setPreviewPhoto(photo)}
                                    className="w-full h-full object-cover cursor-pointer"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => void handleDeletePhoto(photo.id)}
                                    className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center"
                                    aria-label="Eliminar foto"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================= SCREEN 3: REAL-TIME WAITING & AUTO-PDF ================= */}
        {screen === 'waiting' && activeDraft && (
          <div className="space-y-5">
            {activeDraft.estado !== 'completado' ? (
              <section className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 text-center space-y-5">
                <div className="w-20 h-20 mx-auto rounded-full bg-blue-50 border-2 border-blue-200 flex items-center justify-center">
                  <Loader2 className="w-10 h-10 text-blue-600 animate-spin" />
                </div>

                <div className="space-y-1.5">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider bg-blue-100 text-blue-800 px-3 py-1 rounded-full">
                    <Clock className="w-3.5 h-3.5" />
                    Estado: pendiente
                  </span>
                  <h2 className="text-xl font-bold text-slate-900 pt-1">
                    Esperando redacción profesional...
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Tus <strong>{activeDraft.hallazgos.length} hallazgos</strong> (solo texto) ya
                    están en cola en Firebase. Apenas el especialista complete la redacción, el PDF
                    en blanco y negro se generará y descargará automáticamente uniendo tus{' '}
                    <strong>{activePhotos.length} fotos locales</strong>.
                  </p>
                </div>

                <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 text-left text-xs text-slate-700 space-y-1.5">
                  <p>
                    <strong>Empresa / Piscícola:</strong> {activeDraft.empresa}
                  </p>
                  <p>
                    <strong>Veterinario:</strong> {activeDraft.veterinario}
                  </p>
                  {activeDraft.estanque && (
                    <p>
                      <strong>Estanque / Lote:</strong> {activeDraft.estanque}
                    </p>
                  )}
                  {activeDraft.especie && (
                    <p>
                      <strong>Especie:</strong> {activeDraft.especie}
                    </p>
                  )}
                  <p className="text-[11px] text-slate-500 pt-1">
                    ID en cola: <code className="font-mono">{activeDraft.firestoreDocId}</code>
                  </p>
                </div>

                <p className="text-xs text-slate-500">
                  Mantén esta pantalla abierta para la descarga automática. Si necesitas atender
                  otro caso, puedes volver y retomarlo desde <strong>Borradores Pendientes</strong>.
                </p>

                <button
                  type="button"
                  onClick={() => setScreen('setup')}
                  className="w-full py-3.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-sm hover:bg-slate-50 transition"
                >
                  Volver al inicio (sigue escuchando al regresar)
                </button>
              </section>
            ) : (
              <section className="bg-white rounded-3xl border border-emerald-200 shadow-sm p-6 space-y-5">
                <div className="text-center space-y-2">
                  <div className="w-16 h-16 mx-auto rounded-full bg-emerald-100 flex items-center justify-center">
                    <CheckCircle2 className="w-9 h-9 text-emerald-700" />
                  </div>
                  <h2 className="text-xl font-bold text-slate-900">
                    ¡Informe PDF en Blanco y Negro Listo!
                  </h2>
                  <p className="text-sm text-slate-600">
                    El documento se unió con tus{' '}
                    <strong>
                      {activePhotos.length}{' '}
                      {activePhotos.length === 1 ? 'fotografía local' : 'fotografías locales'}
                    </strong>{' '}
                    de IndexedDB.
                  </p>
                  {downloadedFileName && (
                    <p className="text-xs font-mono text-emerald-800 bg-emerald-50 inline-block px-3 py-1 rounded-full border border-emerald-200">
                      {downloadedFileName}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => void handleManualPdfDownload()}
                  className="w-full py-4 px-5 rounded-2xl bg-[#0b2538] hover:bg-[#143a56] text-white font-bold text-base shadow-md flex items-center justify-center gap-2.5 transition"
                >
                  <Download className="w-5 h-5 text-teal-300" />
                  <span>Descargar PDF Nuevamente</span>
                </button>

                {/* Preview of polished text */}
                {activeDraft.textoPulido && (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-600">
                      <FileText className="w-4 h-4" />
                      <span>Vista previa del texto redactado</span>
                    </div>
                    <p className="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                      {activeDraft.textoPulido}
                    </p>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setEmpresa('');
                    setEstanque('');
                    setEspecie('');
                    setActiveDraft(null);
                    setActivePhotos([]);
                    setScreen('setup');
                  }}
                  className="w-full py-3.5 rounded-xl border border-slate-300 text-slate-700 font-bold text-sm hover:bg-slate-50 transition"
                >
                  Iniciar Nueva Necropsia
                </button>
              </section>
            )}
          </div>
        )}
      </main>

      {/* Sticky Bottom Admin Entry Bar (Setup & Waiting views) */}
      {screen !== 'call' && (
        <footer className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 px-4 pt-2.5 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.06)]">
          <div className="max-w-lg mx-auto">
            <Link
              to="/admin"
              className="w-full py-3.5 px-4 rounded-2xl bg-slate-100 hover:bg-slate-200 active:bg-slate-300 border border-slate-300 text-slate-800 font-bold text-sm flex items-center justify-center gap-2 transition"
            >
              <Lock className="w-4 h-4 text-[#0b2538]" />
              <span>Ingresar a Administrador</span>
            </Link>
          </div>
        </footer>
      )}

      {/* Sticky Bottom Submission Bar during Active Call */}
      {screen === 'call' && activeDraft && (
        <div className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-[0_-4px_16px_rgba(0,0,0,0.06)]">
          <div className="max-w-lg mx-auto space-y-1.5">
            {isOnline ? (
              <button
                type="button"
                disabled={isSubmitting || activeDraft.hallazgos.length === 0}
                onClick={() => void handleRequestRedaction()}
                className="w-full py-4 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-500 text-white font-bold text-base shadow-md flex items-center justify-center gap-2 transition active:scale-[0.99]"
              >
                {isSubmitting ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Send className="w-5 h-5" />
                )}
                <span>
                  {isSubmitting
                    ? 'Enviando texto a Firebase...'
                    : 'Solicitar Redacción y Generar PDF'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleRequestRedaction()}
                className="w-full py-4 px-4 rounded-2xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-sm shadow-md flex items-center justify-center gap-2 transition"
              >
                <WifiOff className="w-5 h-5 shrink-0" />
                <span>Sin señal · Guardar en Borradores Pendientes</span>
              </button>
            )}
            <p className="text-[11px] text-center text-slate-500">
              Solo se sube el texto ({activeDraft.hallazgos.length} hallazgos). Las{' '}
              {activePhotos.length} fotos permanecen únicamente en tu celular.
            </p>
          </div>
        </div>
      )}

      {/* Fullscreen Photo Preview Modal */}
      {previewPhoto && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-4"
          onClick={() => setPreviewPhoto(null)}
        >
          <button
            type="button"
            onClick={() => setPreviewPhoto(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/15 text-white"
            aria-label="Cerrar vista previa"
          >
            <X className="w-6 h-6" />
          </button>
          <img
            src={previewPhoto.dataUrl}
            alt="Vista previa clínica"
            className="max-h-[82dvh] max-w-full rounded-xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
