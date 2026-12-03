import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { splitSpeechText } from "./interviewMedia.js";

const MAX_PART_MS = 30000;
// Network ("Google …") voices in Chrome stop long utterances after ~15 s, so
// longer questions prefer an on-device (localService) voice.
const LONG_TEXT_CHARS = 160;

function normaliseLang(value) {
  return String(value || "").replace("_", "-").toLowerCase();
}

/**
 * Browser speechSynthesis wrapper, used when the server AI voice is slow or
 * unavailable.
 *
 * - Text is spoken as sentence-sized utterances, one after another.
 * - prime() must run inside a click/tap (iOS only allows speech that was
 *   started from a user gesture once).
 * - `cancel()` is called ONLY from the candidate's own "Skip" button and when a
 *   fresh question replaces a stuck one. Nothing here cancels on a phase
 *   change, so the AI is never cut off by a state transition.
 */
export default function useSpeechSynthesis() {
  const supported =
    typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined";
  const [voices, setVoices] = useState([]);
  const [speaking, setSpeaking] = useState(false);
  const runRef = useRef(0);
  const primedRef = useRef(false);

  useEffect(() => {
    if (!supported) return undefined;
    const load = () => setVoices(window.speechSynthesis.getVoices?.() || []);
    load();
    window.speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", load);
  }, [supported]);

  const hasVoiceFor = useCallback(
    (lang) => {
      const wanted = normaliseLang(lang);
      const prefix = wanted.slice(0, 2);
      if (!voices.length) {
        // Voice lists can be empty before the browser loads them. Let the
        // utterance try instead of claiming there is no voice.
        return true;
      }
      return voices.some((voice) => {
        const code = normaliseLang(voice.lang);
        return code === wanted || code.startsWith(prefix);
      });
    },
    [voices],
  );

  const voiceFor = useCallback(
    (lang, longText = false) => {
      const wanted = normaliseLang(lang);
      const prefix = wanted.slice(0, 2);
      // Prefer natural / neural voices (Edge "Online (Natural)", Chrome "Google"),
      // but for long text an on-device voice that cannot time out wins.
      const quality = (voice) => {
        let score = /natural|neural|online/i.test(voice.name) ? 2 : /google/i.test(voice.name) ? 1 : 0;
        if (longText && voice.localService) score += 4;
        return score;
      };
      const pick = (list) => [...list].sort((a, b) => quality(b) - quality(a))[0] || null;
      return (
        pick(voices.filter((voice) => normaliseLang(voice.lang) === wanted)) ||
        pick(voices.filter((voice) => normaliseLang(voice.lang).startsWith(prefix))) ||
        null
      );
    },
    [voices],
  );

  /** Unlock speech on iOS: a silent utterance spoken inside the user gesture. */
  const prime = useCallback(() => {
    if (!supported || primedRef.current) return;
    try {
      const utterance = new window.SpeechSynthesisUtterance(" ");
      utterance.volume = 0;
      window.speechSynthesis.speak(utterance);
      primedRef.current = true;
    } catch {
      /* ignore */
    }
  }, [supported]);

  const speakPart = useCallback((text, lang, voice, run) =>
    new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (ok, reason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok, reason });
      };
      try {
        const utterance = new window.SpeechSynthesisUtterance(text);
        utterance.volume = 1;
        utterance.lang = lang || "en-US";
        if (voice) utterance.voice = voice;
        utterance.rate = 1;
        utterance.pitch = 1;
        utterance.onend = () => finish(true, "spoken");
        utterance.onerror = (event) => finish(false, event?.error === "interrupted" || event?.error === "canceled" ? "cancelled" : "blocked");
        window.speechSynthesis.speak(utterance);
        // Some engines never fire onend (tab suspended, no output device).
        // Do NOT start listening on our own: the candidate can tap Skip.
        timer = setTimeout(() => finish(false, runRef.current === run ? "timeout" : "cancelled"),
          Math.min(MAX_PART_MS, 6000 + text.length * 90));
      } catch {
        finish(false, "blocked");
      }
    }), []);

  const speak = useCallback(
    async (text, lang) => {
      const parts = splitSpeechText(text);
      if (!supported || !parts.length) return { spoken: false, reason: "unsupported" };
      if (!hasVoiceFor(lang)) return { spoken: false, reason: "no_voice" };
      const run = runRef.current + 1;
      runRef.current = run;
      const synth = window.speechSynthesis;
      try {
        // A stuck earlier utterance or a paused engine silently blocks new
        // speech in Chrome; clear it before reading the next question.
        if (synth.speaking || synth.pending) synth.cancel();
        synth.resume?.();
      } catch {
        return { spoken: false, reason: "blocked" };
      }
      const voice = voiceFor(lang, String(text || "").length > LONG_TEXT_CHARS);
      setSpeaking(true);
      try {
        for (const part of parts) {
          if (runRef.current !== run) return { spoken: false, reason: "cancelled" };
          const result = await speakPart(part, lang, voice, run);
          if (runRef.current !== run) return { spoken: false, reason: "cancelled" };
          if (!result.ok) return { spoken: false, reason: result.reason };
        }
        return { spoken: true, reason: "spoken" };
      } finally {
        if (runRef.current === run) setSpeaking(false);
      }
    },
    [hasVoiceFor, speakPart, supported, voiceFor],
  );

  /** Only the candidate's Skip button (or a replacing question) may call this. */
  const cancel = useCallback(() => {
    runRef.current += 1;
    if (!supported) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
    setSpeaking(false);
  }, [supported]);

  /** Pause/resume are safe for a proctor overlay: they never discard the text. */
  const pause = useCallback(() => {
    if (!supported) return;
    try { window.speechSynthesis.pause?.(); } catch { /* ignore */ }
  }, [supported]);

  const resume = useCallback(() => {
    if (!supported) return;
    try { window.speechSynthesis.resume?.(); } catch { /* ignore */ }
  }, [supported]);

  return useMemo(
    () => ({ supported, voices, speaking, speak, cancel, pause, resume, prime, hasVoiceFor }),
    [supported, voices, speaking, speak, cancel, pause, resume, prime, hasVoiceFor],
  );
}
