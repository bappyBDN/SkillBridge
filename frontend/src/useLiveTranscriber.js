import { useCallback, useEffect, useRef, useState } from "react";

const WATCHDOG_MS = 4000;
// Chrome ends a silent session with "no-speech" after ~8 s and every session
// after ~60 s. A session with no event at all for this long has hung.
const STALL_MS = 25000;
const MAX_BACKOFF_MS = 5000;
// Several "not-allowed" in a row with no successful start = really blocked.
// A single one is common: Chrome raises it when a restart happens while the
// tab is in the background or right after the screen-share picker.
const BLOCKED_AFTER = 3;

/**
 * Continuous browser speech-to-text for the live interview room.
 *
 * Runs window.SpeechRecognition (webkit-prefixed in Chrome/Edge) on the
 * participant's own microphone. Browsers end a recognition session after
 * silence, after about a minute, on network hiccups and when the tab goes to
 * the background, so this hook keeps it alive for as long as ``enabled``:
 *
 * - restarts after every end, with a capped back-off (never gives up on
 *   transient errors);
 * - restarts at once when the tab becomes visible or focused again;
 * - a watchdog replaces a session that has hung without firing ``onend``;
 * - words still in the live (interim) phrase when a session is cut are
 *   flushed as a final line instead of being lost.
 *
 * ``onFinal(text, { startedAt })`` gets each finalized phrase with the
 * Date.now() at which the phrase began (to date it correctly). ``onInterim``
 * gets the live partial phrase.
 *
 * Returns ``{ status, restart }``. Status: "off" | "starting" | "listening" |
 * "restarting" | "unsupported" | "blocked".
 */
export default function useLiveTranscriber({ enabled, language, onFinal, onInterim }) {
  const [status, setStatus] = useState("off");
  const [generation, setGeneration] = useState(0);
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
    let running = false;
    let restartTimer = 0;
    let failures = 0;
    let deniedInARow = 0;
    let lastActivity = Date.now();
    // The phrase being spoken right now (not yet final).
    let interimText = "";
    let phraseStartedAt = 0;

    const touch = () => { lastActivity = Date.now(); };

    const emitFinal = (text) => {
      const clean = String(text || "").trim();
      if (!clean) return;
      handlers.current.onFinal?.(clean, { startedAt: phraseStartedAt || Date.now() });
    };

    const flushInterim = () => {
      if (interimText) emitFinal(interimText);
      interimText = "";
      phraseStartedAt = 0;
      handlers.current.onInterim?.("");
    };

    const scheduleStart = (delay) => {
      clearTimeout(restartTimer);
      if (stopped) return;
      restartTimer = setTimeout(start, delay);
    };

    const detach = (instance) => {
      if (!instance) return;
      instance.onstart = null;
      instance.onresult = null;
      instance.onerror = null;
      instance.onend = null;
      instance.onaudiostart = null;
      instance.onspeechstart = null;
      try { instance.abort(); } catch { /* ignore */ }
    };

    function start() {
      if (stopped) return;
      detach(recognition);
      const instance = new Recognition();
      recognition = instance;
      instance.lang = language || "en-US";
      instance.continuous = true;
      instance.interimResults = true;
      instance.maxAlternatives = 1;
      instance.onstart = () => {
        running = true;
        failures = 0;
        deniedInARow = 0;
        touch();
        setStatus("listening");
      };
      instance.onaudiostart = touch;
      instance.onspeechstart = () => {
        touch();
        if (!phraseStartedAt) phraseStartedAt = Date.now();
      };
      instance.onresult = (event) => {
        touch();
        let interim = "";
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const text = String(result[0]?.transcript || "").trim();
          if (!text) continue;
          if (!phraseStartedAt) phraseStartedAt = Date.now();
          if (result.isFinal) {
            emitFinal(text);
            phraseStartedAt = 0;
          } else {
            interim += (interim ? " " : "") + text;
          }
        }
        interimText = interim;
        if (interim && !phraseStartedAt) phraseStartedAt = Date.now();
        handlers.current.onInterim?.(interim);
      };
      instance.onerror = (event) => {
        touch();
        const code = event?.error;
        if (code === "not-allowed" || code === "service-not-allowed") {
          deniedInARow += 1;
          if (deniedInARow >= BLOCKED_AFTER) {
            stopped = true;
            setStatus("blocked");
          }
        } else if (code !== "no-speech" && code !== "aborted") {
          // network, audio-capture, language-not-supported…: retry with back-off.
          failures += 1;
        }
      };
      instance.onend = () => {
        if (recognition !== instance) return;
        running = false;
        flushInterim();
        if (stopped) return;
        setStatus("restarting");
        const backoff = deniedInARow
          ? 1500 * deniedInARow
          : Math.min(MAX_BACKOFF_MS, failures ? 600 * failures : 150);
        // Starting from a hidden tab usually fails; the visibility handler restarts us.
        if (document.visibilityState === "hidden" && deniedInARow) return;
        scheduleStart(backoff);
      };
      touch();
      try {
        instance.start();
      } catch {
        // InvalidStateError: a previous session has not fully released the mic yet.
        failures += 1;
        scheduleStart(Math.min(MAX_BACKOFF_MS, 600 * failures));
      }
    }

    const wakeUp = () => {
      if (stopped || document.visibilityState !== "visible") return;
      if (!running) {
        deniedInARow = 0;
        failures = 0;
        scheduleStart(0);
      }
    };

    const watchdog = setInterval(() => {
      if (stopped || document.visibilityState !== "visible") return;
      if (Date.now() - lastActivity > STALL_MS) {
        // Hung session (no onend): replace it.
        flushInterim();
        running = false;
        setStatus("restarting");
        scheduleStart(0);
      }
    }, WATCHDOG_MS);

    document.addEventListener("visibilitychange", wakeUp);
    window.addEventListener("focus", wakeUp);
    setStatus("starting");
    start();

    return () => {
      stopped = true;
      clearTimeout(restartTimer);
      clearInterval(watchdog);
      document.removeEventListener("visibilitychange", wakeUp);
      window.removeEventListener("focus", wakeUp);
      // Keep what was being said when the user mutes or pauses.
      if (interimText) emitFinal(interimText);
      detach(recognition);
      recognition = null;
      handlers.current.onInterim?.("");
    };
  }, [enabled, language, generation]);

  // A manual restart (a user gesture also satisfies stricter browsers).
  const restart = useCallback(() => setGeneration((n) => n + 1), []);

  return { status, restart };
}
