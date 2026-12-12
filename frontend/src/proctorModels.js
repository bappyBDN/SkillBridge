// Shared, preloadable on-device proctoring models.
//
// The verify page starts downloading/compiling these as soon as it mounts, so by
// the time the candidate has granted permissions the face check and the live
// monitor are ready instantly. Models run only in this browser; no media is
// sent anywhere by this module.
import { useEffect, useState } from "react";

// Self-hosted copies are tried first (copied into public/mediapipe/models at
// build time when present locally, see vite.config.js), then Google's CDN, so
// networks that block storage.googleapis.com still work when the files ship
// with the app (BRW-05).
const FACE_MODELS = [
  "/mediapipe/models/face_landmarker.task",
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
];
const OBJECT_MODELS = [
  "/mediapipe/models/efficientdet_lite0.tflite",
  "https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite",
];

const status = { vision: "idle", identity: "idle", visionError: "", identityError: "" };
const listeners = new Set();
const emit = (patch) => {
  Object.assign(status, patch);
  const snapshot = { ...status };
  listeners.forEach((listener) => listener(snapshot));
};

const blankCanvas = () => {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  canvas.getContext("2d")?.fillRect(0, 0, 64, 64);
  return canvas;
};

/** HEAD-check a self-hosted model so a missing file falls through quickly. */
async function modelFileAvailable(path) {
  try {
    const response = await fetch(path, { method: "HEAD", cache: "no-store" });
    const type = response.headers.get("content-type") || "";
    // Dev servers answer unknown paths with the SPA's index.html.
    return response.ok && !type.includes("text/html");
  } catch {
    return false;
  }
}

/**
 * Only the object detector (phone / other device in view), for the AI
 * interview, which runs its own face model. Reuses the exam's model when it
 * is already loaded. Runs on this device only.
 */
let objectPromise = null;
export function loadObjectDetector() {
  if (visionPromise) return visionPromise.then((models) => models.objects || Promise.reject(new Error("object model unavailable")));
  if (!objectPromise) {
    objectPromise = (async () => {
      const vision = await import("@mediapipe/tasks-vision");
      const files = await vision.FilesetResolver.forVisionTasks("/mediapipe/wasm");
      const options = { runningMode: "VIDEO", scoreThreshold: 0.45, maxResults: 10 };
      let lastError;
      for (const source of OBJECT_MODELS) {
        if (source.startsWith("/") && !(await modelFileAvailable(source))) continue;
        for (const delegate of ["GPU", "CPU"]) {
          try {
            return await vision.ObjectDetector.createFromOptions(files, {
              ...options, baseOptions: { modelAssetPath: source, delegate },
            });
          } catch (error) { lastError = error; }
        }
      }
      throw lastError || new Error("object model load failed");
    })().catch((error) => {
      objectPromise = null;
      throw error;
    });
  }
  return objectPromise;
}

let visionPromise = null;
export function preloadVisionModels() {
  if (!visionPromise) {
    emit({ vision: "loading", visionError: "" });
    visionPromise = (async () => {
      const vision = await import("@mediapipe/tasks-vision");
      const files = await vision.FilesetResolver.forVisionTasks("/mediapipe/wasm");
      const createWith = async (Task, options, modelAssetPath) => {
        const base = { ...options.baseOptions, modelAssetPath };
        try { return await Task.createFromOptions(files, { ...options, baseOptions: { ...base, delegate: "GPU" } }); }
        catch { return Task.createFromOptions(files, { ...options, baseOptions: { ...base, delegate: "CPU" } }); }
      };
      // Try each source in order: the self-hosted file, then the CDN.
      const create = async (Task, options, sources) => {
        let lastError;
        for (const source of sources) {
          if (source.startsWith("/") && !(await modelFileAvailable(source))) continue;
          try { return await createWith(Task, options, source); }
          catch (error) { lastError = error; }
        }
        throw lastError || new Error("model load failed");
      };
      // Load both models in parallel instead of one after the other.
      const [faceResult, objectResult] = await Promise.allSettled([
        create(vision.FaceLandmarker, { runningMode: "VIDEO", numFaces: 3 }, FACE_MODELS),
        create(vision.ObjectDetector, { runningMode: "VIDEO", scoreThreshold: 0.45, maxResults: 10 }, OBJECT_MODELS),
      ]);
      if (faceResult.status !== "fulfilled") throw faceResult.reason;
      const models = { face: faceResult.value, objects: objectResult.status === "fulfilled" ? objectResult.value : null };
      // Warm up GPU shaders once so the first real frame is not slow.
      try {
        const canvas = blankCanvas();
        const now = performance.now();
        models.face.detectForVideo(canvas, now);
        models.objects?.detectForVideo(canvas, now + 1);
      } catch { /* warm-up is best effort */ }
      emit({ vision: "ready" });
      return models;
    })().catch((error) => {
      visionPromise = null;
      emit({ vision: "error", visionError: error?.message || "model load failed" });
      throw error;
    });
  }
  return visionPromise;
}

let faceApiPromise = null;
export function loadFaceApi() {
  if (!faceApiPromise) {
    emit({ identity: "loading", identityError: "" });
    faceApiPromise = (async () => {
      const faceapi = await import("@vladmandic/face-api");
      // The bundled tfjs picks its backend lazily; initialise a concrete one
      // (WebGL, then CPU) before loading or running any model.
      const tf = faceapi.tf;
      if (tf?.setBackend) {
        let ready = false;
        for (const backend of ["webgl", "cpu"]) {
          try {
            const selected = await tf.setBackend(backend);
            if (selected === false) continue;
            await tf.ready();
            ready = true;
            break;
          } catch { /* try the next backend */ }
        }
        if (!ready) {
          throw new Error("Face analysis could not start in this browser. Use Chrome or Edge with hardware acceleration enabled, or continue with the manual identity check.");
        }
      }
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri("/face-api/model"),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri("/face-api/model"),
        faceapi.nets.faceRecognitionNet.loadFromUri("/face-api/model"),
      ]);
      try {
        await faceapi.detectAllFaces(blankCanvas(), new faceapi.TinyFaceDetectorOptions({ inputSize: 128 }));
      } catch { /* warm-up is best effort */ }
      emit({ identity: "ready" });
      return faceapi;
    })().catch((error) => {
      faceApiPromise = null;
      emit({ identity: "error", identityError: error?.message || "model load failed" });
      throw error;
    });
  }
  return faceApiPromise;
}

/** Start every model the exam verify page needs. Safe to call repeatedly. */
export function preloadProctorModels({ identity = true } = {}) {
  preloadVisionModels().catch(() => {});
  if (identity) loadFaceApi().catch(() => {});
}

export function useProctorModelStatus() {
  const [snapshot, setSnapshot] = useState(() => ({ ...status }));
  useEffect(() => {
    listeners.add(setSnapshot);
    setSnapshot({ ...status });
    return () => listeners.delete(setSnapshot);
  }, []);
  return snapshot;
}
