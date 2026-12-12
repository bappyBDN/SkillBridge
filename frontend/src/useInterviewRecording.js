import { useEffect, useRef, useState } from "react";
import { api } from "./api.js";

/**
 * Lightweight settings for the full AI interview video: 320x240 at 10 frames a
 * second, about 90 kbit/s video + 24 kbit/s audio (under 1 MB a minute).
 */
export const RECORDING = Object.freeze({
  width: 320,
  height: 240,
  fps: 10,
  videoBitsPerSecond: 90000,
  audioBitsPerSecond: 24000,
  timesliceMs: 10000,
  voiceThreshold: 0.03,
  voiceMinMs: 3000,
  voiceRepeatMs: 30000,
});

const VIDEO_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
const AUDIO_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];

/** The first recording type this browser supports, or "" for its default. */
export function pickRecordingMime(hasVideo, isSupported) {
  const supported = isSupported || ((type) => Boolean(globalThis.MediaRecorder?.isTypeSupported?.(type)));
  return (hasVideo ? VIDEO_TYPES : AUDIO_TYPES).find((type) => supported(type)) || "";
}

/** Root-mean-square level of one audio frame (0 = silence). */
export function rmsLevel(samples) {
  if (!samples?.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Records the whole AI interview (camera + microphone) in small pieces that
 * are uploaded as the interview goes, so a closed tab loses at most the last
 * few seconds. The same microphone also feeds an on-device sound check:
 * sustained sound while the candidate is not answering is reported as an
 * advisory flag (never "another person": the check only measures loudness).
 */
export default function useInterviewRecording({ inviteId, enabled, cameraStream, mobile = false, quietPhase, onFlag, onUnavailable }) {
  const [recording, setRecording] = useState(false);
  const paramsRef = useRef({});
  paramsRef.current = { quietPhase, onFlag, onUnavailable };
  const segmentRef = useRef(-1);

  useEffect(() => {
    if (!enabled || !cameraStream || typeof window === "undefined" || typeof window.MediaRecorder === "undefined") {
      return undefined;
    }
    let cancelled = false;
    let stopped = false;
    let micStream = null;
    let recorder = null;
    let drawTimer = 0;
    let voiceTimer = 0;
    let audioContext = null;
    let queue = Promise.resolve();
    let seq = 0;
    let startedAt = 0;
    const segment = (segmentRef.current += 1);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;

    const upload = (blob, offsetMs) => {
      const piece = seq;
      seq += 1;
      queue = queue.then(async () => {
        if (stopped === "blocked") return;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const form = new FormData();
          form.append("segment", String(segment));
          form.append("seq", String(piece));
          form.append("offset_ms", String(Math.round(offsetMs)));
          form.append("chunk", blob, `interview-${segment}-${piece}.${blob.type.includes("mp4") ? "mp4" : "webm"}`);
          try {
            const result = await api(`/interviews/${inviteId}/recording/chunks`, { method: "POST", form });
            if (result?.capped) stopped = "blocked";
            return;
          } catch (error) {
            // Not in progress any more, deleted, or not allowed: stop trying.
            if ([403, 404, 409, 410, 413, 415].includes(error?.status)) {
              stopped = "blocked";
              return;
            }
            await wait(2000 * (attempt + 1));
          }
        }
      });
    };

    const start = async () => {
      if (!mobile) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false,
          });
        } catch {
          micStream = null;
          paramsRef.current.onUnavailable?.("microphone_unavailable");
        }
      }
      if (cancelled) {
        micStream?.getTracks().forEach((track) => track.stop());
        return;
      }
      // Downscale the camera on a small canvas: the file stays light.
      video.srcObject = cameraStream;
      video.play().catch(() => {});
      const canvas = document.createElement("canvas");
      canvas.width = RECORDING.width;
      canvas.height = RECORDING.height;
      const context = canvas.getContext("2d");
      drawTimer = setInterval(() => {
        if (video.readyState >= 2 && video.videoWidth) {
          const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
          const w = video.videoWidth * scale;
          const h = video.videoHeight * scale;
          context.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
        }
      }, Math.round(1000 / RECORDING.fps));
      const tracks = [
        ...(canvas.captureStream ? canvas.captureStream(RECORDING.fps).getVideoTracks() : []),
        ...(micStream ? micStream.getAudioTracks() : []),
      ];
      if (!tracks.length) {
        paramsRef.current.onUnavailable?.("recording_unsupported");
        return;
      }
      const hasVideo = tracks.some((track) => track.kind === "video");
      const mimeType = pickRecordingMime(hasVideo);
      try {
        recorder = new MediaRecorder(new MediaStream(tracks), {
          ...(mimeType ? { mimeType } : {}),
          videoBitsPerSecond: RECORDING.videoBitsPerSecond,
          audioBitsPerSecond: RECORDING.audioBitsPerSecond,
        });
      } catch {
        paramsRef.current.onUnavailable?.("recording_unsupported");
        return;
      }
      recorder.ondataavailable = (event) => {
        if (event.data?.size) upload(event.data, Date.now() - startedAt);
      };
      startedAt = Date.now();
      recorder.start(RECORDING.timesliceMs);
      setRecording(true);

      if (micStream) {
        const micTrack = micStream.getAudioTracks()[0];
        micTrack?.addEventListener("ended", () => {
          if (!stopped) paramsRef.current.onFlag?.({ type: "microphone_lost", duration_ms: 0, detail: { reason: "track_ended" } });
        });
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          try {
            audioContext = new AudioContextClass();
            audioContext.resume?.().catch(() => {});
            const analyser = audioContext.createAnalyser();
            analyser.fftSize = 2048;
            audioContext.createMediaStreamSource(micStream).connect(analyser);
            const samples = new Float32Array(analyser.fftSize);
            let since = 0;
            let lastFlag = 0;
            voiceTimer = setInterval(() => {
              if (audioContext.state !== "running") return;
              analyser.getFloatTimeDomainData(samples);
              const level = rmsLevel(samples);
              const now = Date.now();
              if (level > RECORDING.voiceThreshold && paramsRef.current.quietPhase?.()) {
                if (!since) since = now;
                if (now - since >= RECORDING.voiceMinMs && now - lastFlag >= RECORDING.voiceRepeatMs) {
                  lastFlag = now;
                  paramsRef.current.onFlag?.({
                    type: "voice_not_answering",
                    duration_ms: now - since,
                    detail: { level: Number(level.toFixed(4)), threshold: RECORDING.voiceThreshold, model: "local_rms_threshold_v1" },
                  });
                  since = 0;
                }
              } else {
                since = 0;
              }
            }, 250);
          } catch {
            // The sound check is optional; the recording continues.
          }
        }
      }
    };
    start();

    return () => {
      cancelled = true;
      if (!stopped) stopped = true;
      clearInterval(drawTimer);
      clearInterval(voiceTimer);
      setRecording(false);
      const release = () => {
        micStream?.getTracks().forEach((track) => track.stop());
        audioContext?.close?.().catch(() => {});
        video.pause();
        video.srcObject = null;
      };
      if (recorder && recorder.state !== "inactive") {
        // The final piece arrives in one more dataavailable event, then uploads.
        recorder.addEventListener("stop", release, { once: true });
        try { recorder.stop(); } catch { release(); }
      } else {
        release();
      }
    };
  }, [enabled, cameraStream, inviteId, mobile]);

  return { recording };
}
