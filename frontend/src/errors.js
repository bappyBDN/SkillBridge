/**
 * Turn an API or client error into text a person can read.
 *
 * The backend raises bare snake_case codes (for example "attempt_cap" or
 * "monitoring_restore_required:camera_started"). A code is never shown alone:
 * it is translated, or a friendly generic message is shown with the code as a
 * small reference for support.
 */

const CODE_RE = /^[a-z][a-z0-9_]*(?::[a-z0-9_,.-]+)?$/;

export function isErrorCode(value) {
  return typeof value === "string" && CODE_RE.test(value.trim());
}

/** The machine code behind an error, if it has one. */
export function errorCode(error) {
  if (!error) return null;
  if (typeof error === "string") return isErrorCode(error) ? error.trim() : null;
  if (isErrorCode(error.code)) return error.code.trim();
  if (isErrorCode(error.message)) return error.message.trim();
  return null;
}

/**
 * Friendly text for codes that are common across the company, admin and
 * interview consoles (FUNC-06). Used when the caller's dictionary has no entry,
 * so a console never shows a bare snake_case code. Keys mirror backend codes.
 */
export const COMMON_ERROR_TEXT = {
  en: {
    network_error: "We could not reach the server. Check your connection and try again.",
    request_timeout: "The server took too long to respond. Please try again.",
    unauthorized: "Your session has ended. Sign in again to continue.",
    forbidden: "You do not have permission to do that.",
    not_found: "We could not find what you were looking for.",
    conflict: "This changed while you were working on it. Refresh and try again.",
    rate_limited: "Too many requests. Please wait a moment and try again.",
    server_error: "The service had a problem. Please try again in a moment.",
    validation_error: "Some details are missing or invalid. Check the form and try again.",
    agent_disabled: "The AI assistant is turned off on this deployment.",
    mcp_disabled: "The MCP console is turned off on this deployment.",
    awaiting_admin_review: "This is waiting for review by the platform team.",
    unresolved_appeals_require_explicit_confirmation: "There are unresolved appeals. Confirm explicitly to continue.",
    tts_unavailable: "Spoken questions are not available right now. Read the question on screen instead.",
    proctoring_off: "Proctoring is turned off for this interview.",
    proctor_precheck_required: "Finish the device check before starting.",
    proctor_consent_required: "Please give proctoring consent before starting.",
    jpeg_snapshot_required: "The snapshot must be a JPEG image. Please try again.",
    invalid_proctor_event: "An exam event could not be recorded. Please continue; nothing was decided automatically.",
    duplicate_question: "A question with the same text already exists.",
    cooldown: "Please wait before trying again.",
    camera_baseline_required_for_this_level: "Complete the camera check before starting this interview.",
    attempt_cap: "You have used all attempts available for this assessment.",
    media_devices_unavailable: "This browser cannot use a camera or microphone here. Open TalentForge over a secure (https) connection in a current version of Chrome, Edge, Firefox or Safari.",
    cv_rate_limited: "Too many CV extractions in the last hour. Please try again later.",
    cv_rate_limited_minutes: "Too many CV extractions in the last hour. Please try again in about {n} min.",
    attempt_state_conflict: "Your exam changed in another request. It has been refreshed; please continue.",
    event_rate_limited: "Too many exam events at once. Please continue; nothing was decided automatically.",
    candidate_data_unavailable: "Candidate data is no longer available (application withdrawn or closed).",
  },
  bn: {
    network_error: "সার্ভারে পৌঁছানো যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।",
    request_timeout: "সার্ভার সাড়া দিতে বেশি সময় নিয়েছে। আবার চেষ্টা করুন।",
    unauthorized: "আপনার সেশন শেষ হয়েছে। চালিয়ে যেতে আবার সাইন ইন করুন।",
    forbidden: "এটি করার অনুমতি আপনার নেই।",
    not_found: "আপনি যা খুঁজছেন তা পাওয়া যায়নি।",
    conflict: "কাজ করার সময় এটি বদলে গেছে। রিফ্রেশ করে আবার চেষ্টা করুন।",
    rate_limited: "অনেক বেশি অনুরোধ। একটু অপেক্ষা করে আবার চেষ্টা করুন।",
    server_error: "সার্ভিসে সমস্যা হয়েছে। একটু পরে আবার চেষ্টা করুন।",
    validation_error: "কিছু তথ্য নেই বা ভুল। ফর্মটি দেখে আবার চেষ্টা করুন।",
    agent_disabled: "এই ডিপ্লয়মেন্টে এআই সহকারী বন্ধ আছে।",
    mcp_disabled: "এই ডিপ্লয়মেন্টে MCP কনসোল বন্ধ আছে।",
    awaiting_admin_review: "এটি প্ল্যাটফর্ম টিমের পর্যালোচনার অপেক্ষায় আছে।",
    unresolved_appeals_require_explicit_confirmation: "কিছু আপিল এখনও নিষ্পত্তি হয়নি। চালিয়ে যেতে স্পষ্টভাবে নিশ্চিত করুন।",
    tts_unavailable: "এখন প্রশ্ন শুনিয়ে পড়া যাচ্ছে না। স্ক্রিনে প্রশ্নটি পড়ুন।",
    proctoring_off: "এই ইন্টারভিউয়ের জন্য প্রক্টরিং বন্ধ আছে।",
    proctor_precheck_required: "শুরু করার আগে ডিভাইস যাচাই শেষ করুন।",
    proctor_consent_required: "শুরু করার আগে প্রক্টরিং সম্মতি দিন।",
    jpeg_snapshot_required: "স্ন্যাপশটটি JPEG ছবি হতে হবে। আবার চেষ্টা করুন।",
    invalid_proctor_event: "একটি পরীক্ষা-ইভেন্ট রেকর্ড করা যায়নি। চালিয়ে যান; স্বয়ংক্রিয়ভাবে কোনো সিদ্ধান্ত নেওয়া হয়নি।",
    duplicate_question: "একই লেখার একটি প্রশ্ন আগে থেকেই আছে।",
    cooldown: "আবার চেষ্টা করার আগে একটু অপেক্ষা করুন।",
    camera_baseline_required_for_this_level: "এই ইন্টারভিউ শুরুর আগে ক্যামেরা যাচাই শেষ করুন।",
    attempt_cap: "এই মূল্যায়নের জন্য সব সুযোগ ব্যবহার হয়ে গেছে।",
    media_devices_unavailable: "এই ব্রাউজার এখানে ক্যামেরা বা মাইক্রোফোন ব্যবহার করতে পারছে না। নিরাপদ (https) সংযোগে Chrome, Edge, Firefox বা Safari-এর বর্তমান সংস্করণে TalentForge খুলুন।",
    cv_rate_limited: "গত এক ঘণ্টায় অনেকবার সিভি প্রসেস করা হয়েছে। পরে আবার চেষ্টা করুন।",
    cv_rate_limited_minutes: "গত এক ঘণ্টায় অনেকবার সিভি প্রসেস করা হয়েছে। প্রায় {n} মিনিট পরে আবার চেষ্টা করুন।",
    attempt_state_conflict: "আপনার পরীক্ষা অন্য একটি অনুরোধে বদলেছে। এটি রিফ্রেশ করা হয়েছে; চালিয়ে যান।",
    event_rate_limited: "একসাথে অনেক পরীক্ষা-ইভেন্ট। চালিয়ে যান; স্বয়ংক্রিয়ভাবে কোনো সিদ্ধান্ত নেওয়া হয়নি।",
    candidate_data_unavailable: "প্রার্থীর তথ্য আর পাওয়া যাচ্ছে না (আবেদন প্রত্যাহার বা বন্ধ করা হয়েছে)।",
  },
};

const NETWORK_RE = /^(failed to fetch|networkerror when attempting to fetch resource\.?|load failed|network ?error|the network connection was lost\.?)$/i;
const CV_PATH_RE = /^\/(api\/)?(cv|candidate\/profile\/(cv|extract|upload))(\/|$|\?)/;
const BARE_STATUS_RE =/^(request failed|internal server error|bad gateway|service unavailable|gateway timeout|not found|forbidden|unauthorized|too many requests|unprocessable (entity|content))$/i;

/** Map an HTTP status (with no useful detail from the server) to a common code. */
function statusCode(status) {
  if (!status) return null;
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 408 || status === 504) return "request_timeout";
  if (status === 409) return "conflict";
  if (status === 422) return "validation_error";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "server_error";
  return null;
}

/**
 * @param error  Error | {code,message} | string
 * @param lookup (key) => translated string, or undefined when missing
 * @param lang   app language used for the built-in COMMON_ERROR_TEXT fallback
 * @returns {{ text: string, code: string|null }} code is set only when the
 *          text is the generic fallback, so the UI can show it muted.
 */
export function describeError(error, lookup = () => undefined, lang = "en") {
  if (!error) return null;
  const common = COMMON_ERROR_TEXT[lang] || COMMON_ERROR_TEXT.en;
  const tr = (key) => {
    const value = lookup(key);
    if (typeof value === "string" && value !== key) return value;
    return common[key] || COMMON_ERROR_TEXT.en[key] || null;
  };
  const generic = () => tr("errorGeneric") || "Something went wrong. Please try again.";
  const message = typeof error === "string" ? error : error.message;
  if (error?.name === "AbortError") return { text: tr("request_timeout"), code: null };
  if (typeof message === "string" && NETWORK_RE.test(message.trim())) return { text: tr("network_error"), code: null };
  // CV parsing is capped per hour (429 + Retry-After); say so in the app language.
  if (error?.status === 429 && typeof error.path === "string" && CV_PATH_RE.test(error.path)) {
    const minutes = error.retryAfter ? Math.max(1, Math.ceil(error.retryAfter / 60)) : 0;
    const text = minutes ? tr("cv_rate_limited_minutes")?.replace("{n}", String(minutes)) : tr("cv_rate_limited");
    return { text: text || tr("cv_rate_limited"), code: null };
  }
  const code = errorCode(error);
  if (code) {
    const direct = tr(code);
    if (direct) return { text: direct, code: null };
    const [prefix, suffix] = code.split(":");
    if (suffix !== undefined) {
      const specific = tr(`${prefix}:${suffix}`) || tr(`${prefix}_${suffix}`);
      if (specific) return { text: specific, code: null };
      const general = tr(`${prefix}:*`);
      if (general) return { text: general, code: null };
    }
    return { text: generic(), code };
  }
  // A bare HTTP status text ("Internal Server Error") is not helpful on its own.
  const fromStatus = statusCode(error?.status);
  if (fromStatus && (typeof message !== "string" || !message.trim() || BARE_STATUS_RE.test(message.trim()))) {
    return { text: tr(fromStatus), code: null };
  }
  if (typeof message === "string" && message.trim()) return { text: message.trim(), code: null };
  return { text: tr("errorGeneric") || tr("error") || "Something went wrong. Please try again.", code: null };
}

/**
 * One-line text for an error, with the support reference appended when the
 * generic fallback was used. Use this for toasts, banners and alert().
 */
export function errorText(error, lookup = () => undefined, lang = "en", referenceLabel = "Reference") {
  const info = describeError(error, lookup, lang);
  if (!info) return "";
  return info.code ? `${info.text} (${referenceLabel}: ${info.code})` : info.text;
}
