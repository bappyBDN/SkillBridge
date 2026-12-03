import { useCallback, useEffect, useRef, useState } from "react";
import {
  RECOGNITION_MAX_FAILURES,
  isFatalRecognitionError,
  recognitionBackoffMs,
} from "./interviewMedia.js";

/**
 * Browser SpeechRecognition (Chrome, Edge and Safari expose it; Firefox does
 * not) used as a live caption preview and as the transcript fallback when
 * server-side transcription is unavailable.
 *
 * The browser may send audio to its vendor for this preview; the consent
 * screen says so. Chrome ends a session after a short silence, so recognition
 * restarts while listening — quickly after a normal end, with exponential
 * backoff (capped) after errors, and never after a fatal error (network,
 * language not supported, microphone capture, permission). `disabled` turns
 * it off entirely (mobile browsers, where it fights the recorder for the mic).
 */
export default function useBrowserRecognition({ lang, active, disabled = false }) {
  const Recognition =
    typeof window !== "undefined"
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;
  const supported = Boolean(Recognition);

  const [transcript, setTranscript] = useState("");
  const [listening, setListening] = useState(false);
  const [fatalError, setFatalError] = useState("");
  const recognitionRef = useRef(null);
  const finalRef = useRef("");
  const activeRef = useRef(false);
  const restartRef = useRef(0);
  const failuresRef = useRef(0);
  const fatalRef = useRef("");
  const langRef = useRef(lang);

  langRef.current = lang;

  const reset = useCallback(() => {
    finalRef.current = "";
    setTranscript("");
  }, []);

  useEffect(() => {
    // A new language deserves a fresh attempt.
    fatalRef.current = "";
    setFatalError("");
  }, [lang]);

  const run = Boolean(active) && !disabled;

  useEffect(() => {
    activeRef.current = run;
    if (!supported || !Recognition) return undefined;

    const cleanup = () => {
      activeRef.current = false;
      clearTimeout(restartRef.current);
      const current = recognitionRef.current;
      recognitionRef.current = null;
      try {
        current?.abort?.();
      } catch {
        /* ignore */
      }
      setListening(false);
    };

    if (!run || fatalRef.current) {
      cleanup();
      return cleanup;
    }
    failuresRef.current = 0;

    const scheduleRestart = (failed) => {
      if (!activeRef.current || fatalRef.current) return;
      if (failed) failuresRef.current += 1;
      if (failuresRef.current > RECOGNITION_MAX_FAILURES) return;
      clearTimeout(restartRef.current);
      restartRef.current = setTimeout(startEngine, recognitionBackoffMs(failuresRef.current));
    };

    function startEngine() {
      if (!activeRef.current || fatalRef.current) return;
      let failed = false;
      try {
        const recognition = new Recognition();
        recognition.lang = langRef.current || "en-US";
        recognition.continuous = true;
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;
        recognition.onstart = () => setListening(true);
        recognition.onresult = (event) => {
          failuresRef.current = 0;
          let finalText = "";
          let interimText = "";
          for (let i = event.resultIndex; i < event.results.length; i += 1) {
            const result = event.results[i];
            if (result.isFinal) finalText += result[0].transcript;
            else interimText += result[0].transcript;
          }
          if (finalText) {
            finalRef.current = `${finalRef.current} ${finalText}`.replace(/\s+/g, " ").trim();
          }
          setTranscript(`${finalRef.current} ${interimText}`.replace(/\s+/g, " ").trim());
        };
        recognition.onerror = (event) => {
          const code = String(event?.error || "");
          if (isFatalRecognitionError(code)) {
            fatalRef.current = code;
            setFatalError(code);
            activeRef.current = false;
            setListening(false);
            return;
          }
          // "no-speech" and "aborted" are normal; anything else backs off.
          if (code && code !== "no-speech" && code !== "aborted") failed = true;
        };
        recognition.onend = () => {
          setListening(false);
          if (recognitionRef.current === recognition) recognitionRef.current = null;
          scheduleRestart(failed);
          failed = false;
        };
        recognitionRef.current = recognition;
        recognition.start();
      } catch {
        setListening(false);
        scheduleRestart(true);
      }
    }

    startEngine();
    return cleanup;
  }, [run, supported, Recognition]);

  return { supported, transcript, listening, reset, fatalError };
}
