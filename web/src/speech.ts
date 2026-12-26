export interface SpeechHandle {
  stop: () => void;
}

type RecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export function speechSupported(): boolean {
  const w = window as Window & { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function startSpeech(options: {
  onText: (text: string, final: boolean) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): SpeechHandle | null {
  const w = window as Window & { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) {
    options.onError("Voice input is not available in this browser. Type your message instead.");
    return null;
  }
  const recognition = new Ctor();
  recognition.lang = navigator.language || "en-US";
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.onresult = (event) => {
    const last = event.results[event.results.length - 1];
    const transcript = last?.[0]?.transcript ?? "";
    const isFinal = Boolean((last as { isFinal?: boolean } | undefined)?.isFinal);
    options.onText(transcript, isFinal);
  };
  recognition.onerror = (event) => {
    options.onError(event.error === "not-allowed" ? "Microphone permission was denied." : `Voice error: ${event.error}`);
  };
  recognition.onend = options.onEnd;
  recognition.start();
  return { stop: () => recognition.stop() };
}
