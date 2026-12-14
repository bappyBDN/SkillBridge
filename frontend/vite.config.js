import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

function copyMediaPipeWasm() {
  return {
    name: "copy-mediapipe-wasm",
    configResolved(config) {
      const source = resolve(config.root, "node_modules/@mediapipe/tasks-vision/wasm");
      const destination = resolve(config.root, "public/mediapipe/wasm");
      if (!existsSync(source)) {
        throw new Error("MediaPipe WASM files are missing. Run npm install in frontend first.");
      }
      mkdirSync(destination, { recursive: true });
      cpSync(source, destination, { recursive: true });
    },
  };
}

/**
 * Self-hosted MediaPipe models (BRW-05). If the .task / .tflite files exist
 * locally — in MEDIAPIPE_MODELS_DIR or frontend/vendor/mediapipe-models — they
 * are copied into public/mediapipe/models so the exam loads them from this
 * origin first. Nothing is downloaded at build time; without local files the
 * app falls back to Google's CDN at runtime.
 */
function copyMediaPipeModels() {
  return {
    name: "copy-mediapipe-models",
    configResolved(config) {
      const candidates = [process.env.MEDIAPIPE_MODELS_DIR, resolve(config.root, "vendor/mediapipe-models")].filter(Boolean);
      const source = candidates.find((dir) => existsSync(dir));
      if (!source) return;
      const files = readdirSync(source).filter((name) => /\.(task|tflite)$/i.test(name));
      if (!files.length) return;
      const destination = resolve(config.root, "public/mediapipe/models");
      mkdirSync(destination, { recursive: true });
      for (const file of files) cpSync(resolve(source, file), resolve(destination, file));
    },
  };
}

function copyFaceApiModels() {
  return {
    name: "copy-faceapi-models",
    configResolved(config) {
      const source = resolve(config.root, "node_modules/@vladmandic/face-api/model");
      const destination = resolve(config.root, "public/face-api/model");
      const required = [
        "tiny_face_detector_model-weights_manifest.json",
        "tiny_face_detector_model.bin",
        "face_landmark_68_tiny_model-weights_manifest.json",
        "face_landmark_68_tiny_model.bin",
        "face_recognition_model-weights_manifest.json",
        "face_recognition_model.bin",
      ];
      if (!existsSync(source)) {
        throw new Error("face-api models are missing. Run npm install in frontend first.");
      }
      mkdirSync(destination, { recursive: true });
      for (const file of required) cpSync(resolve(source, file), resolve(destination, file));
    },
  };
}

// The single-container host uses StaticFiles(html=True), not an SPA fallback.
// Give the public /doc route a real index so direct navigation and refresh work
// there as well as on Vercel/nginx/Vite. Keep the API/static server unchanged.
function buildDocumentationEntry() {
  let outputDirectory;
  return {
    name: "build-documentation-entry",
    apply: "build",
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const destination = resolve(outputDirectory, "doc");
      mkdirSync(destination, { recursive: true });
      cpSync(resolve(outputDirectory, "index.html"), resolve(destination, "index.html"));
    },
  };
}

// Vendor splitting (NFR-24). Heavy exam-only libraries stay in their own lazy
// chunks (they are only reached through dynamic import()), React is cached
// separately from app code.
function manualChunks(id) {
  if (!id.includes("node_modules")) return undefined;
  if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "vendor-react";
  if (/[\\/]node_modules[\\/](@codemirror|@uiw|@lezer|crelt|style-mod|w3c-keyname)[\\/]/.test(id)) return "vendor-codemirror";
  if (/[\\/]node_modules[\\/]@vladmandic[\\/]face-api[\\/]/.test(id)) return "vendor-face-api";
  if (/[\\/]node_modules[\\/]@mediapipe[\\/]/.test(id)) return "vendor-mediapipe";
  return undefined;
}

export default defineConfig({
  plugins: [react(), copyMediaPipeWasm(), copyMediaPipeModels(), copyFaceApiModels(), buildDocumentationEntry()],
  server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:8000", ws: true } } },
  build: {
    // Supported-browser floor (BRW-11): color-mix(), <dialog>, :has() and
    // modern JS. main.jsx shows a notice on anything older.
    target: ["chrome111", "edge111", "firefox121", "safari16.4"],
    rollupOptions: { output: { manualChunks } },
    // face-api (~1.3 MB) is exam-only and lazy-loaded; everything that loads on
    // first paint is far below this limit.
    chunkSizeWarningLimit: 1400,
  },
});
