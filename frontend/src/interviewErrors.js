import { describeError } from "./errors.js";

// Known interview error codes from the server, in plain English for staff.
const STAFF_CODE_TEXT = Object.freeze({
  application_withdrawn: "The candidate withdrew this application, so the interview can no longer be changed.",
  application_closed: "This application is closed, so the interview can no longer be changed.",
  interview_already_started: "The candidate has already started the interview, so its questions are locked.",
  unmarked_answers: "Some answers are not marked yet. Mark them, or explicitly accept the AI draft marks.",
  unresolved_appeals: "There are unresolved integrity appeals. Resolve them before approving.",
});

/** The server's error code, whether sent as a bare string or as {code}. */
export function errorCode(error) {
  const detail = error?.detail;
  if (detail && typeof detail === "object" && detail.code) return String(detail.code);
  if (error?.code) return String(error.code);
  if (typeof detail === "string" && /^[a-z0-9_]+$/.test(detail)) return detail;
  const message = String(error?.message || "");
  return /^[a-z0-9_]+$/.test(message) ? message : "";
}

/**
 * English staff screens (company/admin interview pages): never show a bare
 * snake_case code or a raw transport error. The server's own sentence is kept
 * when it is human text; otherwise the caller's friendly fallback is shown.
 */
export function staffError(error, fallback) {
  if (!error) return fallback;
  const status = Number(error?.status || 0);
  if (!status && (error?.name === "TypeError" || /failed to fetch|network/i.test(String(error?.message || "")))) {
    return "We could not reach the server. Check your connection and try again.";
  }
  if (status >= 500) return "The server could not complete this request. Please try again.";
  const code = errorCode(error);
  if (code && STAFF_CODE_TEXT[code]) return STAFF_CODE_TEXT[code];
  const described = describeError(error, (key) => key);
  if (!described || described.code || /^Request failed \(HTTP/.test(described.text)) return fallback;
  return described.text;
}
