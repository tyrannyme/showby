// Dictation uses the browser's own speech recognition (Chrome, Edge and Safari
// have it; Firefox does not, and there the mic is not offered). It only ever
// fills the field: sending stays the person's act. The browser asks for the
// microphone on the first start, which only a tap makes.
import { useEffect, useRef, useState } from "react";

type Results = ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;

export type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  addEventListener(type: "result", listener: (event: { results: Results }) => void): void;
  addEventListener(type: "error", listener: (event: { error: string }) => void): void;
  addEventListener(type: "end", listener: () => void): void;
  start(): void;
  stop(): void;
  abort(): void;
};

export type RecognitionClass = new () => Recognition;

export function recognitionClass(scope: object = globalThis): RecognitionClass | undefined {
  const found = scope as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  return (found.SpeechRecognition ?? found.webkitSpeechRecognition) as RecognitionClass | undefined;
}

/** What was heard so far. Chrome on Android repeats earlier words in each later result; those replace rather than add. */
export function heard(results: Results): string {
  let text = "";
  for (let i = 0; i < results.length; i++) {
    const part = results[i]![0].transcript.trim();
    text = text && !part.startsWith(text) ? `${text} ${part}` : part;
  }
  return text;
}

export function withSpoken(base: string, spoken: string, most = 2000): string {
  const before = base.trimEnd();
  return (before && spoken ? `${before} ${spoken}` : before || spoken).slice(0, most);
}

export function dictationProblem(error: string): string | null {
  if (error === "aborted") return null;
  if (error === "no-speech") return "Nothing was heard. Tap the mic and speak.";
  if (error === "audio-capture") return "No microphone was found on this device.";
  if (error === "not-allowed" || error === "service-not-allowed")
    return "The microphone is blocked for this page. Allow it in the browser's site settings, then tap the mic again.";
  if (error === "network")
    return "The browser could not reach its speech service. Try again, or type the answer.";
  return "Dictation stopped. Try again, or type the answer.";
}

/** Speaks into a field: each result shows `base` plus what was heard, until stopped. */
export function useDictation(onText: (text: string) => void, make = recognitionClass()) {
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const live = useRef<Recognition | null>(null);
  const write = useRef(onText);
  write.current = onText;
  const abort = () => {
    const recognition = live.current;
    live.current = null;
    recognition?.abort();
    setListening(false);
  };
  useEffect(() => () => live.current?.abort(), []);
  return {
    supported: make !== undefined,
    listening,
    problem,
    /** Stops at once, dropping words not yet shown: the person typed or sent. */
    abort,
    toggle(base: string) {
      if (live.current) return live.current.stop();
      if (!make) return;
      const recognition = new make();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.addEventListener("result", (event) => {
        if (live.current === recognition) write.current(withSpoken(base, heard(event.results)));
      });
      // A dictation stopped by `abort` has already let go; its late events change nothing.
      recognition.addEventListener("error", (event) => {
        if (live.current === recognition) setProblem(dictationProblem(event.error));
      });
      recognition.addEventListener("end", () => {
        if (live.current !== recognition) return;
        live.current = null;
        setListening(false);
      });
      setProblem(null);
      try {
        recognition.start();
      } catch {
        setProblem(dictationProblem(""));
        return;
      }
      live.current = recognition;
      setListening(true);
    },
  };
}
