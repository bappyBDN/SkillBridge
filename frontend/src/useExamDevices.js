import { useCallback, useEffect, useRef, useState } from "react";
import { getUserMediaSafe } from "./browserSupport.js";

/**
 * Map a getUserMedia / AudioContext failure to an error code that the UI
 * translates (errors.js + i18n). Raw engine messages such as "undefined is not
 * an object (evaluating 'navigator.mediaDevices…')" are never shown (BRW-07).
 */
export function deviceErrorCode(error, kind) {
  const name = error?.name || "";
  if (error?.code === "media_devices_unavailable" || error?.message === "media_devices_unavailable") return "media_devices_unavailable";
  if (typeof error?.message === "string" && /^(camera|microphone|audio)_[a-z_]+$/.test(error.message)) return error.message;
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return `${kind}_permission_denied`;
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") return `${kind}_not_found`;
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return `${kind}_in_use`;
  if (name === "TypeError" && typeof navigator !== "undefined" && !navigator.mediaDevices) return "media_devices_unavailable";
  return `${kind}_start_failed`;
}

export const trackLive = (stream, kind = "video") => Boolean(
  (kind === "audio" ? stream?.getAudioTracks() : stream?.getVideoTracks())
    ?.some((track) => track.readyState === "live" && !track.muted),
);

export default function useExamDevices(enabled) {
  const allowed = useRef(enabled);
  allowed.current = enabled;
  useEffect(() => () => { allowed.current = false; }, []);
  const [camera, setCamera] = useState(null);
  const [microphone, setMicrophone] = useState(null);
  const [audioContext, setAudioContext] = useState(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [microphoneReady, setMicrophoneReady] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const enableCamera = useCallback(async () => {
    if (!enabled || busy) return;
    setBusy(true);
    setError("");
    let stream;
    const video = document.createElement("video");
    try {
      stream = await getUserMediaSafe({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      await new Promise((resolve, reject) => {
        const deadline = Date.now() + 8000;
        const check = () => {
          if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0 && trackLive(stream)) return resolve();
          if (Date.now() >= deadline) return reject(new Error("camera_no_frames"));
          requestAnimationFrame(check);
        };
        check();
      });
      if (!allowed.current) throw new Error("camera_setup_cancelled");
      setCamera(stream);
      setCameraReady(true);
    } catch (e) {
      stream?.getTracks().forEach((track) => track.stop());
      setError(deviceErrorCode(e, "camera"));
    } finally {
      video.pause();
      video.srcObject = null;
      setBusy(false);
    }
  }, [enabled, busy]);
  const enableMicrophone = useCallback(async () => {
    if (!enabled || busy) return;
    setBusy(true);
    setError("");
    let stream, context;
    try {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) throw new Error("audio_check_unsupported");
      // Check for the media API before creating an AudioContext we would leak.
      if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.getUserMedia !== "function") throw new Error("media_devices_unavailable");
      context = new Context();
      // Resume directly within the user's click, before the permission picker.
      await context.resume();
      stream = await getUserMediaSafe({ audio: true, video: false });
      if (!trackLive(stream, "audio") || context.state !== "running") throw new Error("microphone_inactive");
      const probe = context.createMediaStreamSource(stream);
      probe.disconnect();
      if (!allowed.current) throw new Error("microphone_setup_cancelled");
      setMicrophone(stream);
      setAudioContext(context);
      setMicrophoneReady(true);
    } catch (e) {
      stream?.getTracks().forEach((track) => track.stop());
      context?.close().catch(() => {});
      setError(e?.message === "audio_check_unsupported" ? "audio_check_unsupported" : deviceErrorCode(e, "microphone"));
    } finally { setBusy(false); }
  }, [enabled, busy]);
  useEffect(() => {
    if (!enabled) {
      camera?.getTracks().forEach((track) => track.stop());
      microphone?.getTracks().forEach((track) => track.stop());
      setCameraReady(false);
      setMicrophoneReady(false);
    }
  }, [enabled, camera, microphone]);
  useEffect(() => {
    const tracks = [...(camera?.getVideoTracks() || []), ...(microphone?.getAudioTracks() || [])];
    const sync = () => { setCameraReady(trackLive(camera)); setMicrophoneReady(trackLive(microphone, "audio") && audioContext?.state === "running"); };
    tracks.forEach((track) => ["ended", "mute", "unmute"].forEach((event) => track.addEventListener(event, sync)));
    audioContext?.addEventListener("statechange", sync);
    sync();
    return () => {
      tracks.forEach((track) => ["ended", "mute", "unmute"].forEach((event) => track.removeEventListener(event, sync)));
      audioContext?.removeEventListener("statechange", sync);
    };
  }, [camera, microphone, audioContext]);
  // Returning from a hidden tab can suspend the AudioContext. Try to resume it
  // so the candidate is not stuck on "microphone inactive" after a focus change.
  useEffect(() => {
    if (!audioContext) return undefined;
    const resume = () => { if (audioContext.state === "suspended") audioContext.resume?.().catch(() => {}); };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    };
  }, [audioContext]);
  useEffect(() => () => camera?.getTracks().forEach((track) => track.stop()), [camera]);
  useEffect(() => () => microphone?.getTracks().forEach((track) => track.stop()), [microphone]);
  useEffect(() => () => { audioContext?.close().catch(() => {}); }, [audioContext]);
  const stop = () => {
    camera?.getTracks().forEach((track) => track.stop());
    microphone?.getTracks().forEach((track) => track.stop());
    setCamera(null);
    setMicrophone(null);
    setAudioContext(null);
  };
  return { camera, microphone, audioContext, cameraReady, microphoneReady, enableCamera, enableMicrophone, busy, error, stop };
}
