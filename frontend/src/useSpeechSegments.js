import { useCallback, useEffect, useRef, useState } from "react";
import { audioBaseType, audioExtension, pickAudioMime } from "./interviewMedia.js";
import { SEGMENT_RULES, segmentDecision } from "./liveInterview.js";

const TICK_MS = 60;
// Audio onset precedes the level crossing the threshold a little.
const ONSET_LEAD_MS = 250;

export function segmentsSupported() {
  return typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined"
    && Boolean(window.AudioContext || window.webkitAudioContext);
}

/**
 * Records the participant's own microphone track and hands out one audio clip
 * per spoken phrase, for server-side transcription (Groq Whisper), the same
 * way the Voice AI interview records answers (MediaRecorder, WebM/Opus or
 * MP4/AAC on Safari).
 *
 * A MediaRecorder runs continuously so the start of a phrase is never
 * clipped; when a pause ends the phrase (see segmentDecision) the recorder is
 * stopped and a fresh one starts immediately on the same track. Every clip is
 * a complete, standalone file. A muted track records silence, so nothing is
 * uploaded while muted.
 *
 * ``onClip({ blob, mimeType, extension, startedAt, durationMs, speechMs })``;
 * ``startedAt`` is the Date.now() when speech began.
 * Returns ``{ status, speaking, restart }``; status: "off" | "listening" | "unsupported" | "error".
 */
export default function useSpeechSegments({ track, enabled, onClip }) {
  const [status, setStatus] = useState("off");
  const [speaking, setSpeaking] = useState(false);
  const [generation, setGeneration] = useState(0);
  const onClipRef = useRef(onClip);
  onClipRef.current = onClip;

  useEffect(() => {
    if (!segmentsSupported()) {
      setStatus("unsupported");
      return undefined;
    }
    if (!enabled || !track || track.readyState === "ended") {
      setStatus("off");
      setSpeaking(false);
      return undefined;
    }
    let stopped = false;
    const stream = new MediaStream([track]);
    const wanted = pickAudioMime(window.MediaRecorder.isTypeSupported?.bind(window.MediaRecorder));
    let recorder = null;
    let clip = null; // { startedClock, firstSpeechAt, speechMs, lastSpeechClock }
    let context = null;
    let analyser = null;
    let source = null;
    let timer = 0;
    let lastTick = 0;

    const newRecorder = () => {
      const options = { audioBitsPerSecond: 32000 };
      if (wanted) options.mimeType = wanted;
      try {
        return new window.MediaRecorder(stream, options);
      } catch {
        return new window.MediaRecorder(stream);
      }
    };

    /** Start recording a new clip; ``keep`` decides whether the previous one is handed out. */
    const rollover = (keep) => {
      const previous = recorder;
      const previousClip = clip;
      if (previous && previous.state !== "inactive") {
        const chunks = previous._chunks;
        previous.onstop = () => {
          if (!keep || !previousClip || !chunks.length) return;
          const type = audioBaseType(previous.mimeType || wanted || "audio/webm");
          onClipRef.current?.({
            blob: new Blob(chunks, { type }),
            mimeType: type,
            extension: audioExtension(type),
            startedAt: previousClip.firstSpeechAt,
            durationMs: Math.round(performance.now() - previousClip.startedClock),
            speechMs: Math.round(previousClip.speechMs),
          });
        };
        try { previous.stop(); } catch { /* ignore */ }
      }
      if (stopped) {
        recorder = null;
        clip = null;
        return;
      }
      const next = newRecorder();
      next._chunks = [];
      next.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) next._chunks.push(event.data);
      };
      next.start(1000);
      recorder = next;
      clip = { startedClock: performance.now(), firstSpeechAt: 0, speechMs: 0, lastSpeechClock: 0 };
    };

    const tick = (samples) => {
      if (stopped || !analyser || !clip) return;
      const now = performance.now();
      const step = lastTick ? Math.min(now - lastTick, 1000) : TICK_MS;
      lastTick = now;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i += 1) {
        const value = (samples[i] - 128) / 128;
        sum += value * value;
      }
      const level = Math.min(1, Math.sqrt(sum / samples.length) * 14);
      const loud = track.enabled && level > SEGMENT_RULES.speechLevel;
      if (loud) {
        if (!clip.firstSpeechAt) clip.firstSpeechAt = Date.now() - ONSET_LEAD_MS;
        clip.speechMs += step;
        clip.lastSpeechClock = now;
      }
      setSpeaking((current) => (current === loud ? current : loud));
      const decision = segmentDecision({
        speechMs: clip.speechMs,
        silenceMs: clip.lastSpeechClock ? now - clip.lastSpeechClock : 0,
        clipMs: now - clip.startedClock,
      });
      if (decision === "cut") rollover(true);
      else if (decision === "recycle") rollover(false);
    };

    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      context = new Context();
      context.resume?.().catch?.(() => {});
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      // Some WebKit builds feed silence to an analyser that is not connected to an output.
      const silent = context.createGain();
      silent.gain.value = 0;
      source.connect(analyser);
      analyser.connect(silent);
      silent.connect(context.destination);
      rollover(false);
      const samples = new Uint8Array(analyser.fftSize);
      timer = setInterval(() => tick(samples), TICK_MS);
      setStatus("listening");
    } catch {
      setStatus("error");
    }

    // A context suspended by the browser (background tab, device change) is resumed.
    const wake = () => {
      if (context?.state === "suspended") context.resume?.().catch?.(() => {});
    };
    document.addEventListener("visibilitychange", wake);
    const onEnded = () => setStatus("error");
    track.addEventListener("ended", onEnded);

    return () => {
      // Hand out the phrase in progress (mute / pause / leave mid-sentence).
      const keep = Boolean(clip && clip.speechMs >= SEGMENT_RULES.minSpeechMs);
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      track.removeEventListener("ended", onEnded);
      rollover(keep);
      try { source?.disconnect(); } catch { /* ignore */ }
      context?.close?.().catch?.(() => {});
      setSpeaking(false);
    };
  }, [track, enabled, generation]);

  const restart = useCallback(() => setGeneration((n) => n + 1), []);
  return { status, speaking, restart };
}
