import { useEffect, useRef, useState } from "react";

/**
 * Continuous browser speech-to-text for the live interview room.
 *
 * Runs window.SpeechRecognition (webkit-prefixed in Chrome/Edge) on the
 * participant's own microphone with continuous + interimResults. Browsers end
 * a recognition session after silence or about a minute, so it is restarted
 * while ``enabled`` stays true. Finalized phrases go to ``onFinal``; the live
 * partial phrase goes to ``onInterim``.
 *
 * Status: "off" | "listening" | "unsupported" | "blocked" | "error".
 */
export default function useLiveTranscriber({ enabled, language, onFinal, onInterim }) {
  const [status, setStatus] = useState("off");
  const handlers = useRef({ onFinal, onInterim });
  handlers.current = { onFinal, onInterim };

  useEffect(() => {
    const Recognition = typeof window !== "undefined"
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;
    if (!Recognition) {
      setStatus("unsupported");
      return undefined;
    }
    if (!enabled) {
      setStatus("off");
      return undefined;
    }
    let stopped = false;
    let recognition = null;
    let restartTimer = 0;
    let failures = 0;

    const start = () => {
      if (stopped) return;
      recognition = new Recognition();
      recognition.lang = language || "en-US";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.onstart = () => {
        failures = 0;
        setStatus("listening");
      };
      recognition.onresult = (event) => {
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = String(result[0]?.transcript || "").trim();
          if (!text) continue;
          if (result.isFinal) handlers.current.onFinal?.(text);
          else interim += (interim ? " " : "") + text;
        }
        handlers.current.onInterim?.(interim);
      };
      recognition.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          stopped = true;
          setStatus("blocked");
        } else if (event.error !== "no-speech" && event.error !== "aborted") {
          failures += 1;
          if (failures > 5) {
            stopped = true;
            setStatus("error");
          }
        }
      };
      recognition.onend = () => {
        handlers.current.onInterim?.("");
        if (!stopped) restartTimer = setTimeout(start, failures ? 1000 * failures : 250);
      };
      try {
        recognition.start();
      } catch {
        restartTimer = setTimeout(start, 1000);
      }
    };

    start();
    return () => {
      stopped = true;
      clearTimeout(restartTimer);
      if (recognition) {
        recognition.onend = null;
        try { recognition.abort(); } catch { /* ignore */ }
      }
      handlers.current.onInterim?.("");
    };
  }, [enabled, language]);

  return status;
}
