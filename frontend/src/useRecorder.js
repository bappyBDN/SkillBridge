import { useCallback, useEffect, useRef, useState } from "react";
import { audioBaseType, audioExtension, pickAudioMime } from "./interviewMedia.js";

const SPEECH_LEVEL = 0.12;
const SPEECH_CALLBACK_MS = 300;

// A microphone that has not opened after this long gets an error + Retry,
// never an endless "Starting your microphone…".
const MIC_OPEN_TIMEOUT_MS = 12000;

function micErrorCode(error) {
  const name = error?.name || "";
  if (name === "MicTimeoutError") return "mic_slow";
  if (name === "NotAllowedError" || name === "SecurityError") return "mic_blocked";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "mic_missing";
  if (name === "NotReadableError" || name === "TrackStartError") return "mic_busy";
  return "mic_failed";
}

function audioContextClass() {
  if (typeof window === "undefined") return null;
  return window.AudioContext || window.webkitAudioContext || null;
}

/**
 * MediaRecorder + AnalyserNode for one answer at a time.
 *
 * - The container is the first one the browser supports (WebM/Opus, MP4/AAC
 *   for Safari, Ogg/Opus) or the browser default; the real recorder.mimeType
 *   is returned with the blob so the upload has the matching type/extension.
 * - Every recording is tagged with the turn id it was started for, and the
 *   last blob is cleared when a new recording starts and after it is handed
 *   out, so a previous answer can never be uploaded for the next question.
 * - The level meter is a ref (read by a small child component with
 *   requestAnimationFrame), never React state, so the interview page does not
 *   re-render 60 times a second. `onSpeech` fires (throttled) when the level
 *   crosses the speech threshold.
 * - The AudioContext is created/resumed inside a user gesture via prime() and
 *   kept between answers. The analyser feeds a silent GainNode connected to
 *   the destination, because some WebKit builds deliver silence to an
 *   analyser that is not connected to an output.
 * - The microphone stream is stopped between answers so the browser's
 *   microphone indicator is off while the AI asks the next question.
 */
export default function useRecorder({ onSpeech } = {}) {
  const supported =
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof window !== "undefined" &&
    typeof window.MediaRecorder !== "undefined";

  const [active, setActive] = useState(false);
  const [errorCode, setErrorCode] = useState("");

  const streamRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const resultRef = useRef(null);
  const turnRef = useRef("");
  const mimeRef = useRef("");
  const contextRef = useRef(null);
  const nodesRef = useRef([]);
  const analyserRef = useRef(null);
  const rafRef = useRef(0);
  const levelRef = useRef(0);
  const stopWaitersRef = useRef([]);
  const startingRef = useRef(null);
  const onSpeechRef = useRef(onSpeech);
  const lastSpeechRef = useRef(0);
  const mountedRef = useRef(true);
  onSpeechRef.current = onSpeech;

  const ensureContext = useCallback(() => {
    const Context = audioContextClass();
    if (!Context) return null;
    let context = contextRef.current;
    if (!context || context.state === "closed") {
      try {
        context = new Context();
      } catch {
        return null;
      }
      contextRef.current = context;
    }
    if (context.state === "suspended") context.resume?.().catch?.(() => {});
    return context;
  }, []);

  /** Call from a click/tap handler so the AudioContext may run (iOS). */
  const prime = useCallback(() => {
    ensureContext();
  }, [ensureContext]);

  const releaseStream = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    nodesRef.current.forEach((node) => {
      try { node.disconnect(); } catch { /* ignore */ }
    });
    nodesRef.current = [];
    analyserRef.current = null;
    try {
      streamRef.current?.getTracks?.().forEach((track) => track.stop());
    } catch {
      /* ignore */
    }
    streamRef.current = null;
    recorderRef.current = null;
    levelRef.current = 0;
    if (mountedRef.current) setActive(false);
  }, []);

  const finishStop = useCallback(() => {
    releaseStream();
    const result = resultRef.current;
    // Hand the blob out once; it is never reused for another answer.
    resultRef.current = null;
    return result;
  }, [releaseStream]);

  const stop = useCallback(async () => {
    // A recording that is still starting is allowed to start, then stopped,
    // so the microphone is never left open behind the candidate's back.
    if (startingRef.current) {
      try { await startingRef.current; } catch { /* ignore */ }
    }
    return new Promise((resolve) => {
      const recorder = recorderRef.current;
      if (!recorder || recorder.state === "inactive") {
        resolve(finishStop());
        return;
      }
      const done = () => resolve(finishStop());
      stopWaitersRef.current.push(done);
      try {
        recorder.stop();
      } catch {
        stopWaitersRef.current = stopWaitersRef.current.filter((item) => item !== done);
        done();
      }
    });
  }, [finishStop]);

  const start = useCallback((turnId = "") => {
    if (!supported) {
      setErrorCode("mic_unsupported");
      return Promise.resolve(false);
    }
    if (recorderRef.current && recorderRef.current.state === "recording") {
      return Promise.resolve(turnRef.current === String(turnId || ""));
    }
    if (startingRef.current) return startingRef.current;
    // A new answer never inherits the previous answer's audio.
    resultRef.current = null;
    chunksRef.current = [];
    turnRef.current = String(turnId || "");
    const run = (async () => {
      try {
        setErrorCode("");
        const request = navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
          video: false,
        });
        let timer = 0;
        const stream = await Promise.race([
          request,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              // If the browser opens the microphone later, close it again.
              request.then((late) => late.getTracks().forEach((track) => track.stop())).catch(() => {});
              reject(Object.assign(new Error("microphone did not open in time"), { name: "MicTimeoutError" }));
            }, MIC_OPEN_TIMEOUT_MS);
          }),
        ]).finally(() => clearTimeout(timer));
        if (!mountedRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return false;
        }
        streamRef.current = stream;
        const wanted = pickAudioMime(window.MediaRecorder.isTypeSupported?.bind(window.MediaRecorder));
        const options = { audioBitsPerSecond: 32000 };
        if (wanted) options.mimeType = wanted;
        let recorder;
        try {
          recorder = new window.MediaRecorder(stream, options);
        } catch {
          // Last resort: let the browser pick everything.
          recorder = new window.MediaRecorder(stream);
        }
        const recordingTurn = turnRef.current;
        const chunks = [];
        chunksRef.current = chunks;
        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) chunks.push(event.data);
        };
        recorder.onstop = () => {
          const mime = recorder.mimeType || mimeRef.current || wanted || "audio/webm";
          const type = audioBaseType(mime);
          resultRef.current = chunks.length
            ? {
              blob: new Blob(chunks, { type }),
              turnId: recordingTurn,
              mimeType: type,
              extension: audioExtension(type),
            }
            : null;
          chunksRef.current = [];
          const waiters = stopWaitersRef.current;
          stopWaitersRef.current = [];
          waiters.forEach((resolve) => {
            try { resolve(); } catch { /* ignore */ }
          });
        };
        recorder.start(500);
        // The real container is only known after start() on some browsers.
        mimeRef.current = recorder.mimeType || wanted || "";
        recorderRef.current = recorder;

        const context = ensureContext();
        if (context) {
          try {
            const source = context.createMediaStreamSource(stream);
            const analyser = context.createAnalyser();
            analyser.fftSize = 1024;
            const silent = context.createGain();
            silent.gain.value = 0;
            source.connect(analyser);
            analyser.connect(silent);
            silent.connect(context.destination);
            nodesRef.current = [source, analyser, silent];
            analyserRef.current = analyser;
            const samples = new Uint8Array(analyser.fftSize);
            const measure = () => {
              const node = analyserRef.current;
              if (!node) return;
              node.getByteTimeDomainData(samples);
              let sum = 0;
              for (let i = 0; i < samples.length; i += 1) {
                const value = (samples[i] - 128) / 128;
                sum += value * value;
              }
              const level = Math.min(1, Math.sqrt(sum / samples.length) * 14);
              levelRef.current = level;
              if (level > SPEECH_LEVEL) {
                const now = Date.now();
                if (now - lastSpeechRef.current >= SPEECH_CALLBACK_MS) {
                  lastSpeechRef.current = now;
                  onSpeechRef.current?.();
                }
              }
              rafRef.current = requestAnimationFrame(measure);
            };
            rafRef.current = requestAnimationFrame(measure);
          } catch {
            /* the level meter is optional; recording continues */
          }
        }
        setActive(true);
        return true;
      } catch (err) {
        setErrorCode(micErrorCode(err));
        releaseStream();
        return false;
      }
    })();
    startingRef.current = run;
    run.finally(() => {
      if (startingRef.current === run) startingRef.current = null;
    });
    return run;
  }, [supported, ensureContext, releaseStream]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Never leave the microphone open after leaving the page.
      const recorder = recorderRef.current;
      try {
        if (recorder && recorder.state !== "inactive") recorder.stop();
      } catch {
        /* ignore */
      }
      releaseStream();
      resultRef.current = null;
      try { contextRef.current?.close?.(); } catch { /* ignore */ }
      contextRef.current = null;
    };
  }, [releaseStream]);

  return {
    supported,
    active,
    errorCode,
    levelRef,
    start,
    stop,
    prime,
    speechLevel: SPEECH_LEVEL,
  };
}
