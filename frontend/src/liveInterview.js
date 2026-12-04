/**
 * Pure helpers for the built-in live interview room (no React, unit-tested).
 */

export const ROLES = Object.freeze({ INTERVIEWER: "INTERVIEWER", CANDIDATE: "CANDIDATE" });

export const SPEECH_LANGUAGES = Object.freeze([
  { value: "en-US", label: "English" },
  { value: "bn-BD", label: "বাংলা" },
]);

/** Only these observations may be sent; the server re-validates and rates them. */
export const PROCTOR_TYPES = Object.freeze([
  "tab_hidden", "window_blur", "face_absent", "multiple_faces",
  "head_turned", "gaze_away", "camera_lost", "camera_analysis_unavailable",
]);

/** Hash route of a room: #/interview/room/<32-hex id>. */
export function roomIdFromHash(hash) {
  const match = String(hash || "").match(/^#\/interview\/room\/([a-f0-9]{16,64})(?:[/?].*)?$/i);
  return match ? match[1] : null;
}

/**
 * WebSocket URL of a room. ``apiBase`` is VITE_API_BASE_URL (split Vercel +
 * Render deployment) or empty for a same-origin API.
 */
export function roomSocketUrl(interviewId, ticket, { apiBase = "", origin = globalThis.location?.origin } = {}) {
  const base = String(apiBase || "").trim().replace(/\/+$/, "").replace(/\/api$/, "") || String(origin || "");
  const url = new URL(`/api/live-interviews/${encodeURIComponent(interviewId)}/ws`, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("ticket", ticket);
  return url.toString();
}

/** "mm:ss" (or "h:mm:ss") offset of a transcript line from the start of the call. */
export function formatOffset(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Transcript lines in time order, de-duplicated by id (a reconnect may resend history). */
export function mergeTranscript(current, incoming) {
  const byId = new Map();
  for (const entry of [...(current || []), ...(incoming || [])]) {
    if (entry && entry.id) byId.set(entry.id, entry);
  }
  return [...byId.values()].sort((a, b) => Number(a.created_at) - Number(b.created_at));
}

export const SEVERITY_LABELS = Object.freeze({ low: "Low", medium: "Medium", high: "High", info: "Info" });

export function speechRecognitionAvailable(win = globalThis.window) {
  return Boolean(win && (win.SpeechRecognition || win.webkitSpeechRecognition));
}
