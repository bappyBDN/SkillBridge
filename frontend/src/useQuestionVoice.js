import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";

/** A server-sent speech_url we are willing to fetch with the bearer token. */
export function isSpeechPath(url, inviteId) {
  if (typeof url !== "string" || !inviteId) return false;
  const prefix = `/api/interviews/${inviteId}/`;
  return url.startsWith(prefix) && /^\/api\/interviews\/[^/?#]+\/turns\/[^/?#]+\/speech$/.test(url);
}

/** Server voice must be playing within this time, or we fall back. */
export const VOICE_START_DEADLINE_MS = 1500;
const SERVER_FETCH_TIMEOUT_MS = 20000;
// 44-byte silent WAV used to unlock the audio element inside a user gesture.
const SILENT_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";

/**
 * Speaks the current question: the server AI voice (prefetched while the
 * previous answer was recorded) when it starts within 1.5 s, otherwise the
 * browser voice, otherwise text on screen with "Tap to listen" once the server
 * audio arrives. A slow voice never blocks the interview.
 *
 * One <audio> element is reused for every question so that priming it inside
 * the Start click (iOS) keeps working for later questions.
 *
 * status: idle | loading | server | browser | text | needs_tap | blocked
 * notice: an interviewI18n key or ""
 */
export default function useQuestionVoice({ inviteId, language, tts }) {
  const [status, setStatus] = useState("idle");
  const [notice, setNotice] = useState("");
  const [listenReady, setListenReady] = useState(false);
  const audioRef = useRef(null);
  const primedRef = useRef(false);
  const cacheRef = useRef({ turnId: "", url: "" });
  const loadRef = useRef(null);
  const turnRef = useRef("");
  const ttsRef = useRef(tts);
  const mountedRef = useRef(true);
  ttsRef.current = tts;

  const element = useCallback(() => {
    if (!audioRef.current && typeof Audio !== "undefined") {
      const audio = new Audio();
      audio.preload = "auto";
      audioRef.current = audio;
    }
    return audioRef.current;
  }, []);

  const detach = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.onended = null;
    audio.onerror = null;
    audio.onplaying = null;
    try { audio.pause(); } catch { /* ignore */ }
  }, []);

  /** Call from a click/tap: unlocks the audio element and speech (iOS). */
  const prime = useCallback(() => {
    ttsRef.current?.prime?.();
    if (primedRef.current) return;
    const audio = element();
    if (!audio) return;
    primedRef.current = true;
    try {
      audio.src = SILENT_WAV;
      audio.play()?.catch?.(() => {});
    } catch {
      /* ignore */
    }
  }, [element]);

  /**
   * Fetch (once per turn) the server voice; resolves to an object URL or "".
   * Uses the question's own speech_url when the server sends one (only a
   * same-origin interview path is accepted), else the standard turn path.
   */
  const load = useCallback((turnId, speechUrl = "") => {
    const current = loadRef.current;
    if (current && current.turnId === turnId) return current.promise;
    current?.controller.abort();
    if (cacheRef.current.url && cacheRef.current.turnId !== turnId) {
      URL.revokeObjectURL(cacheRef.current.url);
      cacheRef.current = { turnId: "", url: "" };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SERVER_FETCH_TIMEOUT_MS);
    const path = isSpeechPath(speechUrl, inviteId) ? speechUrl : `/interviews/${inviteId}/turns/${turnId}/speech`;
    const promise = api(path, {
      responseType: "blob",
      signal: controller.signal,
    })
      .then((blob) => {
        if (!blob || !blob.size || controller.signal.aborted) return "";
        const url = URL.createObjectURL(blob);
        cacheRef.current = { turnId, url };
        if (mountedRef.current && turnRef.current === turnId) setListenReady(true);
        return url;
      })
      .catch(() => "")
      .finally(() => clearTimeout(timer));
    loadRef.current = { turnId, promise, controller };
    return promise;
  }, [inviteId]);

  /**
   * Speak one question. Returns a cancel function (used when the phase changes
   * or a proctor overlay appears). Callbacks: onEnd (finished speaking),
   * onTextOnly (no voice: show the text and give reading time).
   */
  const speak = useCallback(({ turnId, text, speechUrl }, { onEnd, onTextOnly }) => {
    let cancelled = false;
    let started = false;
    let fellBack = false;
    let deadline = 0;
    turnRef.current = turnId;
    const audio = element();
    const cachedUrl = cacheRef.current.turnId === turnId ? cacheRef.current.url : "";
    setListenReady(Boolean(cachedUrl));
    setNotice("");
    setStatus("loading");

    const textOnly = (key) => {
      if (cancelled) return;
      setStatus("text");
      setNotice(key);
      onTextOnly?.();
    };

    const browserVoice = () => {
      const engine = ttsRef.current;
      if (!engine?.supported || !engine.hasVoiceFor(language)) return false;
      started = true;
      setStatus("browser");
      engine.speak(text, language).then((result) => {
        if (cancelled) return;
        if (result.spoken) onEnd?.();
        else if (result.reason === "no_voice" || result.reason === "unsupported") textOnly("voiceNoDevice");
        // The engine reported an error, so nothing is speaking: show the text.
        else if (result.reason === "blocked") textOnly("voiceFailed");
        else if (result.reason !== "cancelled") {
          // No end event (the voice may still be talking): never start
          // listening over it. Skip / Tap to listen stay available.
          setStatus("blocked");
          setNotice("audioBlocked");
        }
      });
      return true;
    };

    const fallback = (why) => {
      if (cancelled || started || fellBack) return;
      fellBack = true;
      clearTimeout(deadline);
      detach();
      if (browserVoice()) return;
      const engine = ttsRef.current;
      textOnly(!engine?.supported ? "voiceNoBrowser" : why === "slow" ? "voiceSlow" : "voiceNoDevice");
    };

    const playServer = (url) => {
      if (cancelled || fellBack) return;
      if (!audio) {
        fallback("error");
        return;
      }
      audio.onplaying = () => {
        if (cancelled || fellBack) return;
        started = true;
        clearTimeout(deadline);
        setStatus("server");
      };
      audio.onended = () => {
        if (!cancelled && !fellBack) onEnd?.();
      };
      audio.onerror = () => {
        if (!cancelled && !started) fallback("error");
      };
      try {
        audio.src = url;
        audio.volume = 1;
      } catch {
        fallback("error");
        return;
      }
      const playing = audio.play();
      playing?.catch?.((error) => {
        if (cancelled || started || fellBack) return;
        if (error?.name === "NotAllowedError") {
          // Autoplay with sound refused: try the browser voice, else one tap.
          clearTimeout(deadline);
          if (!browserVoice()) {
            fellBack = true;
            setStatus("needs_tap");
            setNotice("audioBlocked");
          }
        } else {
          fallback("error");
        }
      });
    };

    deadline = setTimeout(() => fallback("slow"), VOICE_START_DEADLINE_MS);
    if (cachedUrl) {
      playServer(cachedUrl);
    } else {
      load(turnId, speechUrl).then((url) => {
        if (cancelled || fellBack || started) return;
        if (url) playServer(url);
        else fallback("unavailable");
      });
    }

    return () => {
      cancelled = true;
      clearTimeout(deadline);
      detach();
    };
  }, [detach, element, language, load]);

  /** Inside a tap: play the server audio for this turn right now. */
  const playNow = useCallback((onEnd) => {
    const audio = element();
    const url = cacheRef.current.url;
    if (!audio || !url) return false;
    audio.onplaying = () => setStatus("server");
    audio.onended = () => onEnd?.();
    audio.onerror = null;
    if (audio.src !== url) audio.src = url;
    audio.currentTime = 0;
    audio.play()?.catch?.(() => setNotice("audioBlocked"));
    setNotice("");
    return true;
  }, [element]);

  /** Candidate pressed Skip: stop every voice. */
  const stop = useCallback(() => {
    detach();
    ttsRef.current?.cancel?.();
  }, [detach]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadRef.current?.controller.abort();
      const audio = audioRef.current;
      if (audio) {
        audio.onended = null;
        audio.onerror = null;
        audio.onplaying = null;
        try { audio.pause(); } catch { /* ignore */ }
      }
      if (cacheRef.current.url) URL.revokeObjectURL(cacheRef.current.url);
      cacheRef.current = { turnId: "", url: "" };
    };
  }, []);

  return { status, notice, listenReady, prime, speak, playNow, stop, load };
}
