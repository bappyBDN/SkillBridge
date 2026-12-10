/** Pure face-photo rules shared by photoCheck.js and its tests (IS-02). */
export const PHOTO_GUIDANCE =
  "Use a recent, well-lit, front-facing photo of yourself alone, taken within the last year.";

const MESSAGES = {
  no_face: "No face was found in this photo. " + PHOTO_GUIDANCE,
  multiple_faces: "This photo shows more than one face. " + PHOTO_GUIDANCE,
  face_too_small: "The face in this photo is too small or far away to compare reliably. " + PHOTO_GUIDANCE,
  unclear: "The face in this photo is not clear enough to compare reliably. " + PHOTO_GUIDANCE,
};

/** Pure rule check on a face-api detection result; exported for tests. */
export function assessFaceDetections(detections, imageWidth, imageHeight) {
  if (!detections?.length) return { ok: false, reason: "no_face", message: MESSAGES.no_face };
  if (detections.length > 1) return { ok: false, reason: "multiple_faces", message: MESSAGES.multiple_faces };
  const detection = detections[0].detection || detections[0];
  const box = detection.box || {};
  const shortest = Math.min(Number(imageWidth) || 0, Number(imageHeight) || 0);
  const minimum = Math.max(64, shortest * 0.15);
  if (!(Number(box.width) >= minimum)) return { ok: false, reason: "face_too_small", message: MESSAGES.face_too_small };
  if (Number(detection.score) < 0.6) return { ok: false, reason: "unclear", message: MESSAGES.unclear };
  return { ok: true, reason: "ok", message: "" };
}

/**
 * How close a live scan is to the profile photo, in words a candidate can act
 * on. face-api descriptors are compared by Euclidean distance: lower is
 * closer, and 0.60 is the usual same-person threshold.
 */
export const MATCH_THRESHOLD = 0.6;
export function describeFaceMatch(distance) {
  const d = Number(distance);
  if (!Number.isFinite(d)) return { match: false, band: "unknown", label: "Not compared" };
  if (d <= 0.45) return { match: true, band: "strong", label: "Strong match" };
  if (d <= MATCH_THRESHOLD) return { match: true, band: "match", label: "Match" };
  if (d <= 0.7) return { match: false, band: "weak", label: "Too different to confirm" };
  return { match: false, band: "none", label: "No match" };
}
