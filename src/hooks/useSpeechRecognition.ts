import { useCallback, useEffect, useRef, useState } from 'react';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: ((this: SpeechRecognitionInstance, ev: Event) => void) | null;
  onend: ((this: SpeechRecognitionInstance, ev: Event) => void) | null;
  onerror: ((this: SpeechRecognitionInstance, ev: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((this: SpeechRecognitionInstance, ev: SpeechRecognitionEventLike) => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  }
}

const PHOTO_COMMAND_REGEX = /\b(tomar\s+fotograf[ií]a|tomar\s+foto|toma\s+foto|sacar\s+foto)\b/gi;

function normalizeSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '').trim();
}

export interface UseSpeechRecognitionOptions {
  lang?: string;
  onFinalFinding: (text: string) => void;
  onPhotoCommand: () => void;
}

export function useSpeechRecognition({
  lang = 'es-CO',
  onFinalFinding,
  onPhotoCommand,
}: UseSpeechRecognitionOptions) {
  const [isSupported] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  });

  const [isListening, setIsListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const shouldKeepListeningRef = useRef(false);
  const onFinalFindingRef = useRef(onFinalFinding);
  const onPhotoCommandRef = useRef(onPhotoCommand);

  useEffect(() => {
    onFinalFindingRef.current = onFinalFinding;
  }, [onFinalFinding]);

  useEffect(() => {
    onPhotoCommandRef.current = onPhotoCommand;
  }, [onPhotoCommand]);

  const stop = useCallback(() => {
    shouldKeepListeningRef.current = false;
    setIsListening(false);
    setInterimText('');
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors if already ended
      }
    }
  }, []);

  const start = useCallback(() => {
    if (!isSupported) {
      setErrorMessage(
        'Tu navegador no soporta reconocimiento de voz (Web Speech API). Puedes escribir los hallazgos manualmente.',
      );
      return;
    }

    setErrorMessage(null);
    shouldKeepListeningRef.current = true;

    const SpeechCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechCtor) return;

    // Clean up any previous instance
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        // Ignore
      }
    }

    const recognition = new SpeechCtor();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      setIsListening(true);
      setErrorMessage(null);
    };

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      let currentInterim = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript ?? '';

        if (result.isFinal) {
          const trimmed = transcript.trim();
          if (!trimmed) continue;

          const hasPhotoCommand = PHOTO_COMMAND_REGEX.test(trimmed);
          PHOTO_COMMAND_REGEX.lastIndex = 0;

          if (hasPhotoCommand) {
            const withoutCommand = normalizeSpaces(trimmed.replace(PHOTO_COMMAND_REGEX, ''));
            PHOTO_COMMAND_REGEX.lastIndex = 0;

            if (withoutCommand.length > 0) {
              onFinalFindingRef.current(withoutCommand);
            }
            onPhotoCommandRef.current();
          } else {
            const cleanText = normalizeSpaces(trimmed);
            if (cleanText.length > 0) {
              onFinalFindingRef.current(cleanText);
            }
          }
          setInterimText('');
        } else {
          currentInterim += transcript;
        }
      }

      if (currentInterim) {
        setInterimText(currentInterim.trim());
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (event.error === 'no-speech') {
        // Normal silence pause; let onend restart smoothly
        return;
      }
      if (event.error === 'aborted') {
        return;
      }
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        shouldKeepListeningRef.current = false;
        setIsListening(false);
        setErrorMessage('Permiso de micrófono denegado. Habilita el micrófono en tu navegador.');
        return;
      }
      if (event.error === 'network') {
        setErrorMessage(
          'El dictado por voz requiere conexión o paquete de voz offline instalado en el celular. Puedes agregar hallazgos manualmente.',
        );
        shouldKeepListeningRef.current = false;
        setIsListening(false);
        return;
      }
      setErrorMessage(`Error de reconocimiento de voz: ${event.error}`);
    };

    recognition.onend = () => {
      setInterimText('');
      if (shouldKeepListeningRef.current) {
        // Auto-restart after silence pause on mobile Chrome so continuous dictation feels seamless
        try {
          recognition.start();
        } catch {
          setIsListening(false);
          shouldKeepListeningRef.current = false;
        }
      } else {
        setIsListening(false);
      }
    };

    recognitionRef.current = recognition;

    try {
      recognition.start();
    } catch {
      setErrorMessage('No se pudo iniciar el micrófono. Intenta nuevamente.');
      setIsListening(false);
      shouldKeepListeningRef.current = false;
    }
  }, [isSupported, lang]);

  const toggle = useCallback(() => {
    if (isListening || shouldKeepListeningRef.current) {
      stop();
    } else {
      start();
    }
  }, [isListening, start, stop]);

  useEffect(() => {
    return () => {
      shouldKeepListeningRef.current = false;
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore
        }
      }
    };
  }, []);

  return {
    isSupported,
    isListening,
    interimText,
    errorMessage,
    start,
    stop,
    toggle,
    clearError: () => setErrorMessage(null),
  };
}
