import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  BellRing,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Delete,
  ExternalLink,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Send,
  Settings,
  Sparkles,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { completeInforme, subscribeToInformesByStatus } from '../lib/firebase';
import { buildAdminCopyPayload, copyTextToClipboard } from '../lib/prompt';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import type { FirestoreInforme } from '../types';

const PIN_STORAGE_KEY = 'vetaqua_admin_pin';
const SESSION_UNLOCK_KEY = 'vetaqua_admin_unlocked';
const DEFAULT_PIN = import.meta.env.VITE_ADMIN_PIN || '1234';
const GEMINI_URL = 'https://gemini.google.com';

function getStoredPin(): string {
  try {
    const saved = localStorage.getItem(PIN_STORAGE_KEY);
    if (saved && /^\d{4}$/.test(saved)) return saved;
  } catch {
    // Ignore
  }
  return DEFAULT_PIN;
}

function playNotificationBeep() {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // Ignore autoplay restrictions
  }
}

function formatIsoTime(iso?: string): string {
  if (!iso) return 'Recién recibido';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Recién recibido';
  return date.toLocaleString('es-CO', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminPage() {
  const isOnline = useOnlineStatus();

  const [isUnlocked, setIsUnlocked] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(SESSION_UNLOCK_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState(false);

  // PIN change modal
  const [showPinModal, setShowPinModal] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [pinModalMsg, setPinModalMsg] = useState<string | null>(null);

  // Reports state
  const [activeTab, setActiveTab] = useState<'pendiente' | 'completado'>('pendiente');
  const [pendingReports, setPendingReports] = useState<FirestoreInforme[]>([]);
  const [completedReports, setCompletedReports] = useState<FirestoreInforme[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [firebaseError, setFirebaseError] = useState<string | null>(null);

  // Visual alert when a new pending report arrives in real time
  const [newArrivalAlert, setNewArrivalAlert] = useState<string | null>(null);
  const knownPendingIdsRef = useRef<Set<string> | null>(null);

  // Per-card copy confirmation & polished text draft
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [polishedByCardId, setPolishedByCardId] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  const showToast = useCallback((type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4000);
  }, []);

  // Handle PIN digit entry
  const pushDigit = useCallback((digit: string) => {
    setPinError(false);
    setPinInput((prev) => {
      if (prev.length >= 4) return prev;
      const next = prev + digit;
      if (next.length === 4) {
        if (next === getStoredPin()) {
          try {
            sessionStorage.setItem(SESSION_UNLOCK_KEY, '1');
          } catch {
            // Ignore
          }
          setIsUnlocked(true);
          return '';
        } else {
          setPinError(true);
          window.setTimeout(() => setPinInput(''), 350);
          return next;
        }
      }
      return next;
    });
  }, []);

  const popDigit = useCallback(() => {
    setPinError(false);
    setPinInput((prev) => prev.slice(0, -1));
  }, []);

  // Desktop keyboard support on PIN screen
  useEffect(() => {
    if (isUnlocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) {
        pushDigit(e.key);
      } else if (e.key === 'Backspace') {
        popDigit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isUnlocked, pushDigit, popDigit]);

  // Real-time Firestore subscriptions when unlocked
  useEffect(() => {
    if (!isUnlocked) return;

    setIsLoading(true);
    setFirebaseError(null);

    const unsubPending = subscribeToInformesByStatus(
      'pendiente',
      (items) => {
        setPendingReports(items);
        setIsLoading(false);

        if (knownPendingIdsRef.current === null) {
          knownPendingIdsRef.current = new Set(items.map((i) => i.id));
        } else {
          const newlyArrived = items.filter((i) => !knownPendingIdsRef.current?.has(i.id));
          if (newlyArrived.length > 0) {
            setNewArrivalAlert(
              newlyArrived.length === 1
                ? `Nuevo informe pendiente: ${newlyArrived[0].empresa}`
                : `${newlyArrived.length} nuevos informes pendientes recibidos`,
            );
            playNotificationBeep();
          }
          knownPendingIdsRef.current = new Set(items.map((i) => i.id));
        }
      },
      (err) => {
        console.error('Admin pending listener error:', err);
        setIsLoading(false);
        setFirebaseError(
          'No se pudo conectar a Firebase Firestore. Revisa tu conexión o las reglas de seguridad de la colección "informes".',
        );
      },
    );

    const unsubCompleted = subscribeToInformesByStatus(
      'completado',
      (items) => {
        setCompletedReports(items.slice(0, 15));
      },
      () => {
        // Handled by pending listener
      },
    );

    return () => {
      unsubPending();
      unsubCompleted();
    };
  }, [isUnlocked]);

  const handleLock = () => {
    try {
      sessionStorage.removeItem(SESSION_UNLOCK_KEY);
    } catch {
      // Ignore
    }
    knownPendingIdsRef.current = null;
    setIsUnlocked(false);
    setPinInput('');
  };

  const handleChangePin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4}$/.test(newPin)) {
      setPinModalMsg('El PIN debe tener exactamente 4 dígitos numéricos.');
      return;
    }
    try {
      localStorage.setItem(PIN_STORAGE_KEY, newPin);
      setPinModalMsg(null);
      setNewPin('');
      setShowPinModal(false);
      showToast('success', 'PIN de acceso actualizado correctamente.');
    } catch {
      setPinModalMsg('No se pudo guardar el nuevo PIN.');
    }
  };

  const handleCopyPromptAndText = async (informe: FirestoreInforme) => {
    const payload = buildAdminCopyPayload(informe);
    const ok = await copyTextToClipboard(payload);
    if (ok) {
      setCopiedId(informe.id);
      showToast('success', 'Prompt + hallazgos copiados al portapapeles.');
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === informe.id ? null : curr));
      }, 3000);
    } else {
      showToast('error', 'No se pudo copiar automáticamente. Permite el acceso al portapapeles.');
    }
  };

  const handlePasteFromClipboard = async (informeId: string) => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setPolishedByCardId((prev) => ({ ...prev, [informeId]: text }));
      }
    } catch {
      showToast('error', 'Mantén presionado el cuadro de texto y selecciona "Pegar".');
    }
  };

  const handleSendPolishedReport = async (informe: FirestoreInforme) => {
    const polished = (polishedByCardId[informe.id] ?? '').trim();
    if (!polished) {
      showToast('error', 'Pega primero la respuesta redactada por Gemini.');
      return;
    }

    setSubmittingId(informe.id);
    try {
      await completeInforme(informe.id, polished);
      setPolishedByCardId((prev) => {
        const copy = { ...prev };
        delete copy[informe.id];
        return copy;
      });
      setNewArrivalAlert(null);
      showToast(
        'success',
        `Informe de ${informe.empresa} enviado. El PDF se descargará automáticamente al veterinario.`,
      );
    } catch (err) {
      console.error('Error completing report:', err);
      showToast('error', 'No se pudo actualizar Firebase. Verifica tu señal.');
    } finally {
      setSubmittingId(null);
    }
  };

  // ================= LOCKED PIN GATE =================
  if (!isUnlocked) {
    return (
      <div className="min-h-dvh bg-[#0b2538] text-white flex flex-col justify-between px-4 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <div className="max-w-sm w-full mx-auto flex items-center justify-between">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm text-teal-200 hover:text-white transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Vista Veterinario</span>
          </Link>
          <span className="text-xs uppercase tracking-wider text-slate-300 font-semibold">
            Acceso Restringido
          </span>
        </div>

        <div className="max-w-xs w-full mx-auto my-auto py-8 text-center space-y-6">
          <div className="space-y-2">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-teal-500/20 border border-teal-400/30 flex items-center justify-center">
              <Lock className="w-8 h-8 text-teal-300" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight">Panel Admin VetAqua</h1>
            <p className="text-xs text-slate-300">
              Ingresa tu PIN numérico de 4 dígitos (por defecto: <strong className="text-white">1234</strong>)
            </p>
          </div>

          {/* 4 PIN dots */}
          <div className="flex items-center justify-center gap-4 py-2">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className={`w-4 h-4 rounded-full border-2 transition-all ${
                  pinError
                    ? 'bg-red-500 border-red-400 scale-110'
                    : idx < pinInput.length
                      ? 'bg-teal-400 border-teal-300 scale-110'
                      : 'border-slate-500 bg-transparent'
                }`}
              />
            ))}
          </div>

          {pinError && (
            <p className="text-xs font-semibold text-red-300">PIN incorrecto. Intenta de nuevo.</p>
          )}

          {/* Numeric Keypad */}
          <div className="grid grid-cols-3 gap-3 pt-2">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                onClick={() => pushDigit(digit)}
                className="h-16 rounded-2xl bg-white/10 hover:bg-white/20 active:bg-teal-500/40 text-2xl font-bold transition"
              >
                {digit}
              </button>
            ))}
            <div />
            <button
              type="button"
              onClick={() => pushDigit('0')}
              className="h-16 rounded-2xl bg-white/10 hover:bg-white/20 active:bg-teal-500/40 text-2xl font-bold transition"
            >
              0
            </button>
            <button
              type="button"
              onClick={popDigit}
              className="h-16 rounded-2xl bg-white/5 hover:bg-white/15 active:bg-white/25 flex items-center justify-center transition"
              aria-label="Borrar dígito"
            >
              <Delete className="w-6 h-6 text-slate-200" />
            </button>
          </div>
        </div>

        <p className="text-center text-[11px] text-slate-400">
          VetAqua Informes · Procesamiento Manual de Redacción
        </p>
      </div>
    );
  }

  // ================= UNLOCKED ADMIN DASHBOARD =================
  return (
    <div className="min-h-dvh bg-[#f4f7f9] text-slate-900 flex flex-col">
      {/* Header (iOS safe-area aware) */}
      <header className="sticky top-0 z-30 bg-[#0b2538] text-white shadow-md pt-[env(safe-area-inset-top)]">
        <div className="max-w-lg mx-auto px-4 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <Link
              to="/"
              className="p-1.5 -ml-1.5 rounded-lg hover:bg-white/10 transition"
              title="Volver a vista Veterinario"
            >
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold truncate">Admin · Redacción</h1>
                {pendingReports.length > 0 && (
                  <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-red-500 text-white text-xs font-bold animate-pulse">
                    {pendingReports.length}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-teal-200/90 leading-none">
                Cola en tiempo real · Firebase
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-semibold ${
                isOnline ? 'bg-emerald-500/20 text-emerald-200' : 'bg-amber-500/25 text-amber-200'
              }`}
            >
              {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
            </span>
            <button
              type="button"
              onClick={() => {
                setNewPin('');
                setPinModalMsg(null);
                setShowPinModal(true);
              }}
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 transition"
              title="Cambiar PIN"
              aria-label="Cambiar PIN"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleLock}
              className="p-2 rounded-lg bg-white/10 hover:bg-red-500/40 transition"
              title="Bloquear panel"
              aria-label="Bloquear panel"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Toast */}
      {toast && (
        <div className="fixed top-[calc(4.25rem+env(safe-area-inset-top))] left-0 right-0 z-50 px-4 pointer-events-none">
          <div
            className={`max-w-lg mx-auto rounded-xl px-4 py-3 shadow-lg text-sm font-medium flex items-center gap-2.5 pointer-events-auto border ${
              toast.type === 'error'
                ? 'bg-red-50 text-red-900 border-red-200'
                : 'bg-emerald-50 text-emerald-900 border-emerald-200'
            }`}
          >
            {toast.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            )}
            <span className="flex-1">{toast.message}</span>
            <button type="button" onClick={() => setToast(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-lg w-full mx-auto px-4 py-4 pb-12 space-y-4">
        {/* Visual Alert Banner when new pending report arrives */}
        {newArrivalAlert && (
          <div className="rounded-2xl bg-amber-500 text-white p-4 shadow-md flex items-center justify-between gap-3 animate-bounce">
            <div className="flex items-center gap-3">
              <BellRing className="w-6 h-6 shrink-0" />
              <div>
                <p className="font-bold text-sm">¡Llegó un nuevo informe!</p>
                <p className="text-xs text-amber-50">{newArrivalAlert}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNewArrivalAlert(null)}
              className="p-1 rounded-lg hover:bg-white/20"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        )}

        {firebaseError && (
          <div className="rounded-2xl bg-red-50 border border-red-200 p-4 text-xs text-red-900 flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold text-sm">Error de conexión con Firestore</p>
              <p className="mt-0.5 leading-relaxed">{firebaseError}</p>
            </div>
          </div>
        )}

        {/* Filter Tabs */}
        <div className="grid grid-cols-2 gap-2 bg-slate-200/70 p-1 rounded-2xl">
          <button
            type="button"
            onClick={() => setActiveTab('pendiente')}
            className={`py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition ${
              activeTab === 'pendiente'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>Pendientes</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] ${
                pendingReports.length > 0
                  ? 'bg-red-100 text-red-700'
                  : 'bg-slate-200 text-slate-600'
              }`}
            >
              {pendingReports.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('completado')}
            className={`py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition ${
              activeTab === 'completado'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>Completados</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-100 text-emerald-700">
              {completedReports.length}
            </span>
          </button>
        </div>

        {/* Pending Queue */}
        {activeTab === 'pendiente' && (
          <div className="space-y-5">
            {isLoading ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-8 text-center space-y-2">
                <Loader2 className="w-7 h-7 animate-spin text-teal-600 mx-auto" />
                <p className="text-sm text-slate-500">Escuchando informes pendientes...</p>
              </div>
            ) : pendingReports.length === 0 ? (
              <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <h2 className="font-bold text-slate-800">Sin informes pendientes</h2>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Esta pantalla se actualiza automáticamente en tiempo real. Recibirás una alerta
                  visual apenas el veterinario envíe una necropsia.
                </p>
              </div>
            ) : (
              pendingReports.map((informe) => {
                const isCopied = copiedId === informe.id;
                const polishedValue = polishedByCardId[informe.id] ?? '';
                const isSending = submittingId === informe.id;

                return (
                  <article
                    key={informe.id}
                    className="bg-white rounded-3xl border-2 border-amber-300 shadow-sm overflow-hidden"
                  >
                    {/* Card Header */}
                    <div className="bg-amber-50 border-b border-amber-200 px-5 py-3.5 flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-ping shrink-0" />
                          <h2 className="font-bold text-base text-slate-900 truncate">
                            {informe.empresa}
                          </h2>
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          <strong>{informe.veterinario}</strong>
                          {informe.estanque ? ` · ${informe.estanque}` : ''}
                          {informe.especie ? ` · ${informe.especie}` : ''}
                        </p>
                      </div>
                      <span className="shrink-0 text-[11px] font-semibold text-amber-800 bg-amber-100 px-2.5 py-1 rounded-full">
                        {formatIsoTime(informe.creadoEnIso)}
                      </span>
                    </div>

                    <div className="p-5 space-y-4">
                      {/* Raw dictated findings preview */}
                      <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-2">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                          Hallazgos dictados ({informe.hallazgos.length})
                        </p>
                        <ol className="space-y-1.5 text-sm text-slate-800">
                          {informe.hallazgos.map((h, idx) => (
                            <li key={idx} className="leading-snug">
                              <span className="font-bold text-[#0b2538]">
                                {h.numero ?? idx + 1}.
                              </span>{' '}
                              {h.texto}
                              {h.cantidadFotos > 0 && (
                                <span className="ml-1.5 inline-block text-[11px] font-semibold text-teal-700 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded">
                                  {h.cantidadFotos} {h.cantidadFotos === 1 ? 'foto' : 'fotos'}
                                </span>
                              )}
                            </li>
                          ))}
                        </ol>
                      </div>

                      {/* STEP 1: Giant Copy Prompt + Text Button */}
                      <button
                        type="button"
                        onClick={() => void handleCopyPromptAndText(informe)}
                        className={`w-full py-5 px-4 rounded-2xl font-bold text-base shadow-md flex items-center justify-center gap-2.5 transition active:scale-[0.98] ${
                          isCopied
                            ? 'bg-emerald-600 text-white'
                            : 'bg-[#0b2538] hover:bg-[#143a56] text-white'
                        }`}
                      >
                        {isCopied ? (
                          <>
                            <Check className="w-6 h-6 shrink-0" />
                            <span>¡Copiado! Ahora abre Gemini</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-6 h-6 shrink-0 text-teal-300" />
                            <span>1. Copiar Prompt + Texto</span>
                          </>
                        )}
                      </button>

                      {/* Direct Open Gemini Button */}
                      <a
                        href={GEMINI_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full py-3.5 px-4 rounded-2xl bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-900 font-bold text-sm flex items-center justify-center gap-2 transition"
                      >
                        <Sparkles className="w-4 h-4 text-indigo-600" />
                        <span>Abrir Gemini</span>
                        <ExternalLink className="w-4 h-4 opacity-70" />
                      </a>

                      {/* Large Textarea to Paste Gemini Response */}
                      <div className="space-y-2 pt-1">
                        <div className="flex items-center justify-between">
                          <label
                            htmlFor={`polished-${informe.id}`}
                            className="text-xs font-bold uppercase tracking-wider text-slate-700"
                          >
                            Respuesta de Gemini (texto pulido)
                          </label>
                          <button
                            type="button"
                            onClick={() => void handlePasteFromClipboard(informe.id)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 hover:text-teal-900 px-2 py-1 rounded-lg bg-teal-50"
                          >
                            <ClipboardPaste className="w-3.5 h-3.5" />
                            <span>Pegar</span>
                          </button>
                        </div>

                        <textarea
                          id={`polished-${informe.id}`}
                          rows={7}
                          value={polishedValue}
                          onChange={(e) =>
                            setPolishedByCardId((prev) => ({
                              ...prev,
                              [informe.id]: e.target.value,
                            }))
                          }
                          placeholder="Pega aquí la redacción final de Gemini manteniendo la numeración 1., 2., 3. para vincular las fotos..."
                          className="w-full rounded-2xl border border-slate-300 bg-white p-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20 leading-relaxed"
                        />
                      </div>

                      {/* STEP 2: Send Polished Report Button */}
                      <button
                        type="button"
                        disabled={isSending || !polishedValue.trim()}
                        onClick={() => void handleSendPolishedReport(informe)}
                        className="w-full py-4 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-500 text-white font-bold text-base shadow-md flex items-center justify-center gap-2 transition active:scale-[0.98]"
                      >
                        {isSending ? (
                          <Loader2 className="w-5 h-5 animate-spin" />
                        ) : (
                          <Send className="w-5 h-5" />
                        )}
                        <span>
                          {isSending ? 'Enviando a Firebase...' : '2. Enviar Informe Pulido'}
                        </span>
                      </button>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        )}

        {/* Recent Completed Reports */}
        {activeTab === 'completado' && (
          <div className="space-y-3">
            {completedReports.length === 0 ? (
              <div className="bg-white rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
                Aún no hay informes completados.
              </div>
            ) : (
              completedReports.map((informe) => (
                <article
                  key={informe.id}
                  className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-bold text-slate-900">{informe.empresa}</h3>
                      <p className="text-xs text-slate-500">
                        {informe.veterinario} · {formatIsoTime(informe.completadoEnIso || informe.creadoEnIso)}
                      </p>
                    </div>
                    <span className="text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      Completado
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 whitespace-pre-wrap line-clamp-4 bg-slate-50 p-3 rounded-xl border border-slate-100">
                    {informe.texto_pulido}
                  </p>
                </article>
              ))
            )}
          </div>
        )}
      </main>

      {/* Change PIN Modal */}
      {showPinModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          onClick={() => setShowPinModal(false)}
        >
          <form
            onSubmit={handleChangePin}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-3xl max-w-xs w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-teal-700" />
                <h3 className="font-bold text-slate-900">Cambiar PIN (4 dígitos)</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowPinModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <input
              type="password"
              inputMode="numeric"
              pattern="\d{4}"
              maxLength={4}
              value={newPin}
              onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder="Ej. 4829"
              className="w-full text-center tracking-[0.5em] text-2xl font-bold rounded-xl border border-slate-300 py-3 focus:border-teal-600 focus:outline-none"
            />

            {pinModalMsg && <p className="text-xs text-red-600 font-medium">{pinModalMsg}</p>}

            <button
              type="submit"
              className="w-full py-3 rounded-xl bg-[#0b2538] hover:bg-[#133b57] text-white font-bold text-sm"
            >
              Guardar nuevo PIN
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
