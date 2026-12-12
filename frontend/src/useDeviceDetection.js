import { useEffect, useRef } from "react";
import { captureFrame } from "./useCameraAnalysis.js";
import { loadObjectDetector } from "./proctorModels.js";

const PHONE_LABELS = new Set(["cell phone", "mobile phone", "phone"]);
const CHECK_EVERY_MS = 900;
// While the same device stays in view, report it again at most once a minute.
const REPEAT_AFTER_MS = 60000;

/** The most confident phone in one detector result, or null. */
export function phoneInDetections(detections) {
  let best = null;
  for (const detection of detections || []) {
    for (const category of detection?.categories || []) {
      const label = String(category?.categoryName || "").toLowerCase();
      if (PHONE_LABELS.has(label) && (!best || category.score > best.score)) {
        best = { label, score: Number(category.score) || 0 };
      }
    }
  }
  return best;
}

/**
 * Other-device checks for the AI interview, like the initial exam proctoring:
 *  - a phone in the camera view for at least ``minMs`` (on-device object
 *    model; the frame never leaves the browser except as the flag snapshot),
 *  - a second display attached to the computer (``screen.isExtended``).
 * It only reports facts for a human reviewer; it never stops the interview.
 */
export default function useDeviceDetection({ videoRef, enabled, paused = false, minMs = 2000, onFlag, onUnavailable }) {
  const paramsRef = useRef({});
  paramsRef.current = { paused, minMs, onFlag, onUnavailable };

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let timer = 0;
    let detector = null;
    let lastTimestamp = 0;
    let since = 0;
    let sentAt = 0;
    const loop = async () => {
      if (cancelled) return;
      const params = paramsRef.current;
      const video = videoRef.current;
      if (detector && video && video.readyState >= 2 && video.videoWidth
          && !params.paused && document.visibilityState !== "hidden") {
        try {
          const timestamp = Math.max(lastTimestamp + 1, Math.round(performance.now()));
          lastTimestamp = timestamp;
          const phone = phoneInDetections(detector.detectForVideo(video, timestamp)?.detections);
          const now = Date.now();
          if (phone) {
            if (!since) since = now;
            if (now - since >= params.minMs && (!sentAt || now - sentAt >= REPEAT_AFTER_MS)) {
              sentAt = now;
              const shot = await captureFrame(video);
              if (!cancelled) {
                params.onFlag?.({
                  type: "phone_detected",
                  duration_ms: now - since,
                  detail: { label: phone.label, score: Number(phone.score.toFixed(3)), model: "efficientdet_lite0" },
                  shot,
                });
              }
            }
          } else {
            since = 0;
            sentAt = 0;
          }
        } catch {
          // A failed frame is skipped; the next one is tried.
        }
      }
      if (!cancelled) timer = setTimeout(loop, CHECK_EVERY_MS);
    };
    loadObjectDetector()
      .then((instance) => {
        if (cancelled) return;
        detector = instance;
        loop();
      })
      .catch(() => {
        if (!cancelled) paramsRef.current.onUnavailable?.("object_detector_unavailable");
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, videoRef]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || !window.screen) return undefined;
    const screen = window.screen;
    let reported = false;
    const check = () => {
      if (screen.isExtended && !reported) {
        reported = true;
        paramsRef.current.onFlag?.({
          type: "multiple_displays", duration_ms: 0,
          detail: { displays: 2, source: "screen.isExtended" }, shot: null,
        });
      } else if (!screen.isExtended) {
        reported = false;
      }
    };
    check();
    screen.addEventListener?.("change", check);
    return () => screen.removeEventListener?.("change", check);
  }, [enabled]);
}
