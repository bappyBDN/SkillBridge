/**
 * Profile photo quality check for identity verification (IS-02).
 *
 * Runs on this device with the same face model as the identity check. It only
 * checks that the photo shows exactly one clear, large-enough face. It never
 * estimates age, gender or any other personal trait (AGENTS.md); whether the
 * photo is a recent photo of the candidate is confirmed by the live face match.
 */
import { loadFaceApi } from "./proctorModels.js";
import { assessFaceDetections } from "./photoFaceRules.js";

export { describeFaceMatch, MATCH_THRESHOLD, PHOTO_GUIDANCE } from "./photoFaceRules.js";

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read the image."));
    image.src = src;
  });
}

/**
 * { ok, reason, message, descriptor } for an image URL. Throws only when the
 * face model itself cannot run (callers then fall back to the server rules).
 */
export async function checkProfilePhoto(src) {
  const faceapi = await loadFaceApi();
  const image = await loadImage(src);
  const detections = await faceapi
    .detectAllFaces(image, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.4 }))
    .withFaceLandmarks(true)
    .withFaceDescriptors();
  const result = assessFaceDetections(detections, image.naturalWidth || image.width, image.naturalHeight || image.height);
  return { ...result, descriptor: result.ok ? detections[0].descriptor : null };
}
