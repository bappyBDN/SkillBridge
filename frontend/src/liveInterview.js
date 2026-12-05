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
  "tab_hidden", "window_blur", "tab_visible", "window_blur_end",
  "face_absent", "multiple_faces",
  "head_turned", "gaze_away", "camera_lost", "camera_analysis_unavailable",
]);

/** Leave event -> the event that closes it when the candidate comes back. */
export const RETURN_FOR = Object.freeze({ tab_hidden: "tab_visible", window_blur: "window_blur_end" });
export const RETURN_TYPES = Object.freeze(Object.values(RETURN_FOR));

/** 32-hex id, generated in the browser so a resend after a reconnect is stored once. */
export function newEventId(cryptoImpl = globalThis.crypto) {
  if (cryptoImpl?.getRandomValues) {
    const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  let out = "";
  while (out.length < 32) out += Math.floor(Math.random() * 16).toString(16);
  return out;
}

/** "18 s", "2 min 5 s". */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (total < 60) return `${total} s`;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** Wall-clock time of a stored (epoch seconds) timestamp, e.g. "3:04:12 PM". */
export function formatClockTime(epochSeconds, locale) {
  const value = Number(epochSeconds);
  if (!value) return "";
  return new Date(value * 1000).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

/**
 * "12:03 into the call · 3:04:12 PM" pieces for an event. ``offset`` is empty
 * when the call start is unknown (or the event happened before it).
 */
export function eventTime(epochSeconds, startedAt, locale) {
  const at = Number(epochSeconds) || 0;
  const start = Number(startedAt) || 0;
  return {
    offset: start && at >= start - 1 ? formatOffset(at - start) : "",
    clock: formatClockTime(at, locale),
  };
}

/** Alerts newest first, de-duplicated by id (updates replace the old copy). */
export function mergeAlerts(current, incoming) {
  const byId = new Map();
  for (const alert of [...(current || []), ...(incoming || [])]) {
    if (alert && alert.id) byId.set(alert.id, { ...(byId.get(alert.id) || {}), ...alert });
  }
  return [...byId.values()].sort((a, b) => Number(b.created_at) - Number(a.created_at));
}

/**
 * The leave event the candidate has not come back from yet, or null.
 * Only the most recent leave counts: an older unclosed one was interrupted
 * by a reload or disconnect.
 */
export function openAwayEpisode(alerts) {
  const leaves = (alerts || []).filter((a) => RETURN_FOR[a.type]);
  if (!leaves.length) return null;
  const latest = leaves.reduce((a, b) => (Number(b.created_at) > Number(a.created_at) ? b : a));
  return latest.detail?.returned_at ? null : latest;
}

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

/**
 * Phrase segmentation for server transcription (pure, unit-tested).
 * A clip is cut after a pause, so every upload is one phrase; very long
 * speech is cut at the next short pause (or hard at the max) so captions
 * never lag far behind.
 */
export const SEGMENT_RULES = Object.freeze({
  speechLevel: 0.12,     // same speech threshold as the Voice AI interview recorder
  silenceCutMs: 900,     // pause that ends a phrase
  shortPauseMs: 250,     // pause good enough to cut a long phrase
  softMaxMs: 20000,
  hardMaxMs: 30000,
  minSpeechMs: 350,      // less than this is a cough/click, not worth a Whisper call
  idleRestartMs: 15000,  // recycle a clip that has heard nothing
});

/** "continue" | "cut" (upload this clip) | "recycle" (drop it, start fresh). */
export function segmentDecision({ speechMs, silenceMs, clipMs }, rules = SEGMENT_RULES) {
  if (speechMs <= 0) return clipMs >= rules.idleRestartMs ? "recycle" : "continue";
  if (clipMs >= rules.hardMaxMs) return speechMs >= rules.minSpeechMs ? "cut" : "recycle";
  if (silenceMs >= rules.silenceCutMs) return speechMs >= rules.minSpeechMs ? "cut" : "recycle";
  if (clipMs >= rules.softMaxMs && silenceMs >= rules.shortPauseMs) return "cut";
  return "continue";
}
