/**
 * Pure browser-compatibility helpers for the voice AI interview.
 *
 * No React and no direct browser globals: callers pass in the capability they
 * need (isTypeSupported, a user agent, a track) so the rules are unit tested.
 */

// MediaRecorder formats in order of preference. Chrome/Edge/Firefox record
// WebM/Opus; Safari (macOS and iOS) records MP4/AAC; some Firefox builds only
// offer Ogg/Opus. When none is reported we omit mimeType and let the browser
// choose, then read recorder.mimeType after start().
export const AUDIO_MIME_CANDIDATES = Object.freeze([
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/ogg;codecs=opus",
]);

/** First supported recording type, or "" to omit mimeType entirely. */
export function pickAudioMime(isTypeSupported) {
  if (typeof isTypeSupported !== "function") return "";
  for (const mime of AUDIO_MIME_CANDIDATES) {
    try {
      if (isTypeSupported(mime)) return mime;
    } catch {
      /* a throwing probe means "not supported" */
    }
  }
  return "";
}

/** The MIME type without codec parameters, always an audio/* type. */
export function audioBaseType(mime) {
  let base = String(mime || "").split(";")[0].trim().toLowerCase();
  if (!base) return "audio/webm";
  // Some engines report the container as video/* for an audio-only stream.
  if (base.startsWith("video/")) base = "audio/" + base.slice(6);
  if (base === "audio/x-m4a" || base === "audio/m4a") base = "audio/mp4";
  return base;
}

/** File extension that matches the recorded container. */
export function audioExtension(mime) {
  const base = audioBaseType(mime);
  if (base === "audio/mp4" || base === "audio/aac") return "m4a";
  if (base === "audio/ogg") return "ogg";
  if (base === "audio/wav" || base === "audio/x-wav") return "wav";
  if (base === "audio/mpeg") return "mp3";
  return "webm";
}

/**
 * The recording to upload for `turnId`, or null. A recording made for another
 * question (or an empty one) is never uploaded, so a previous answer's audio
 * can never be attached to the next question.
 */
export function answerAudioFor(recorded, turnId) {
  if (!recorded || !turnId || String(recorded.turnId || "") !== String(turnId)) return null;
  if (!recorded.blob || !(Number(recorded.blob.size) > 0)) return null;
  return recorded;
}

// SpeechRecognition errors that will not fix themselves by restarting.
export const FATAL_RECOGNITION_ERRORS = Object.freeze([
  "network",
  "language-not-supported",
  "audio-capture",
  "not-allowed",
  "service-not-allowed",
]);

export function isFatalRecognitionError(code) {
  return FATAL_RECOGNITION_ERRORS.includes(String(code || ""));
}

export const RECOGNITION_BACKOFF_CAP_MS = 8000;
export const RECOGNITION_MAX_FAILURES = 6;

/** Restart delay after `failures` consecutive failed sessions (0 = healthy). */
export function recognitionBackoffMs(failures) {
  const n = Math.max(0, Math.floor(Number(failures) || 0));
  return Math.min(RECOGNITION_BACKOFF_CAP_MS, 250 * 2 ** n);
}

/** Phones and tablets, including iPadOS that reports a desktop UA. */
export function isMobileBrowser(userAgent = "", platform = "", maxTouchPoints = 0) {
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(String(userAgent))) return true;
  return String(platform) === "MacIntel" && Number(maxTouchPoints) > 1;
}

/**
 * Split question text into sentence-sized utterances. Chrome desktop stops a
 * single long utterance after about 15 seconds, so each part stays short.
 * Handles the Bangla danda (।) as a sentence end.
 */
export function splitSpeechText(text, maxChars = 180) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?।]+(?:[.!?।]+|$)/g) || [clean];
  const parts = [];
  for (const raw of sentences) {
    let sentence = raw.trim();
    while (sentence.length > maxChars) {
      const window = sentence.slice(0, maxChars);
      let cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("; "), window.lastIndexOf(": "));
      if (cut < maxChars / 3) cut = window.lastIndexOf(" ");
      if (cut <= 0) cut = maxChars;
      parts.push(sentence.slice(0, cut + 1).trim());
      sentence = sentence.slice(cut + 1).trim();
    }
    if (sentence) parts.push(sentence);
  }
  return parts;
}

/** Extra time to read a question that could not be spoken (2–15 s). */
export function readingAllowanceMs(text) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(2000, Math.min(15000, words * 300));
}

/**
 * Strict screen share: "monitor" is an entire screen; another surface is the
 * wrong choice; a browser that cannot report displaySurface (older Firefox,
 * Safari) is accepted as "unverified" and never blocks the candidate.
 */
export function classifyShareSurface(track) {
  let surface = "";
  try {
    surface = String(track?.getSettings?.().displaySurface || "");
  } catch {
    surface = "";
  }
  if (!surface) return { verdict: "unverified", surface: "unverified" };
  return { verdict: surface === "monitor" ? "monitor" : "wrong", surface };
}

function pad(value) {
  return String(Math.abs(Math.trunc(value))).padStart(2, "0");
}

/**
 * A <input type="datetime-local"> value ("2026-12-05T14:30") is wall-clock time
 * with no zone. Store it as ISO-8601 with the browser's offset so the meeting
 * time means the same instant for everyone.
 */
export function localInputToIso(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || "").trim());
  if (!match) return String(value || "").trim();
  const [, y, mo, d, h, mi, s] = match;
  const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s || 0));
  if (Number.isNaN(date.getTime())) return String(value).trim();
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${y}-${mo}-${d}T${h}:${mi}:${pad(s || 0)}${sign}${pad(offset / 60)}:${pad(offset % 60)}`;
}

/** The reverse, for editing a stored value in a datetime-local input. */
export function isoToLocalInput(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) return text;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Human display of a stored meeting time in the viewer's own time zone. */
export function formatMeetingTime(value, locale) {
  const text = String(value || "").trim();
  if (!text) return "";
  // Only zone-qualified ISO values are converted; free text stays as typed.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(text)) return text;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  try {
    return date.toLocaleString(locale || undefined, {
      dateStyle: "medium", timeStyle: "short", timeZoneName: "short",
    });
  } catch {
    return date.toLocaleString();
  }
}
