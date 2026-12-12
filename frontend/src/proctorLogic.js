/**
 * Pure proctoring helpers shared by the interview UI and unit tests.
 * Thresholds come from the server (/proctor/config); the fallbacks below only
 * keep the UI usable if that request fails.
 */

export const DEFAULT_PROCTOR_RULES = {
  rule_version: "interview-proctor-v2",
  event_cooldown_seconds: 30,
  max_events_per_session: 40,
  max_shots_per_session: 25,
  gaze_suppression_ms: 3000,
  thresholds: {
    face_absent: { min_ms: 4000, high_ms: 12000 },
    multiple_faces: { min_ms: 2000 },
    head_turned: { min_ms: 5000, degrees: 25 },
    gaze_away: { min_ms: 5000, cumulative_ms: 12000, window_ms: 30000, deviation: 0.18 },
    gaze_pattern: { episodes: 3 },
    phone_detected: { min_ms: 2000 },
    voice_not_answering: { min_ms: 3000 },
  },
  severity: {
    face_absent: "medium",
    multiple_faces: "high",
    head_turned: "medium",
    gaze_away: "low",
    camera_analysis_unavailable: "info",
    camera_lost: "medium",
    tab_hidden: "low",
    window_blur: "low",
    fullscreen_exit: "medium",
    copy: "low",
    cut: "low",
    paste: "low",
    context_menu: "low",
    printscreen: "low",
    devtools_shortcut: "low",
    second_tab: "medium",
    beforeunload: "low",
    screen_share_started: "info",
    screen_share_stopped: "medium",
    screen_share_unavailable: "medium",
    phone_detected: "high",
    multiple_displays: "medium",
    voice_not_answering: "low",
    microphone_lost: "medium",
    recording_unavailable: "info",
    fullscreen_enter: "info",
  },
};

export function mergeProctorRules(remote) {
  if (!remote || typeof remote !== "object") return DEFAULT_PROCTOR_RULES;
  return {
    ...DEFAULT_PROCTOR_RULES,
    ...remote,
    thresholds: { ...DEFAULT_PROCTOR_RULES.thresholds, ...(remote.thresholds || {}) },
    severity: { ...DEFAULT_PROCTOR_RULES.severity, ...(remote.severity || {}) },
  };
}

/** Reading-time suppression after a new question appears. */
export function isGazeSuppressed(questionShownAt, now, suppressionMs) {
  if (!questionShownAt) return false;
  return now - Number(questionShownAt) < Math.max(0, Number(suppressionMs || 0));
}

/**
 * ~2.5 fps normally; slower when a frame costs too much or the tab is hidden.
 * Returns the next delay in milliseconds.
 */
export function analysisDelayMs(processingMs, hidden = false) {
  if (hidden) return 1000;
  const cost = Math.max(0, Number(processingMs || 0));
  if (cost > 250) return 900;
  if (cost > 120) return 650;
  return 400;
}

/**
 * Attach the proctor's page listeners and return a cleanup that removes the
 * very same function references (with the same capture flag). Each handler
 * must be created once by the caller; nothing here wraps it again.
 *
 * handlers: { fullscreen, visibility, blur, focus, copy, cut, paste,
 *             contextmenu, keydown, pagehide } (any may be omitted)
 */
export function bindProctorListeners(doc, win, handlers = {}) {
  const plan = [
    [doc, "fullscreenchange", handlers.fullscreen, false],
    [doc, "visibilitychange", handlers.visibility, false],
    [win, "blur", handlers.blur, false],
    [win, "focus", handlers.focus, false],
    [doc, "copy", handlers.copy, true],
    [doc, "cut", handlers.cut, true],
    [doc, "paste", handlers.paste, true],
    [doc, "contextmenu", handlers.contextmenu, true],
    [doc, "keydown", handlers.keydown, true],
    [win, "pagehide", handlers.pagehide, false],
  ].filter(([target, , handler]) => target && typeof target.addEventListener === "function"
    && typeof handler === "function");
  plan.forEach(([target, type, handler, capture]) => target.addEventListener(type, handler, capture));
  let bound = true;
  return () => {
    if (!bound) return;
    bound = false;
    plan.forEach(([target, type, handler, capture]) => target.removeEventListener(type, handler, capture));
  };
}

/** One stable handler per clipboard/context-menu event type. */
export function clipboardHandlers(report) {
  return {
    copy: () => report("copy", {}, 0),
    cut: () => report("cut", {}, 0),
    paste: () => report("paste", {}, 0),
    contextmenu: () => report("context_menu", {}, 0),
  };
}

/** Which blocking overlay (if any) the interview must show. */
export function proctorOverlay({ level, fullscreenActive, cameraLive, shareLive, secondTab }) {
  if (level === "off" || level === "light") return null;
  if (secondTab) return { reason: "second_tab", title: "Another tab has this interview open" };
  if (!fullscreenActive) return { reason: "fullscreen_exit", title: "Return to full screen to continue" };
  if (level === "standard" || level === "strict") {
    if (!cameraLive) return { reason: "camera_lost", title: "Your camera is not available" };
  }
  if (level === "strict" && !shareLive) {
    return { reason: "screen_share_stopped", title: "Share your entire screen to continue" };
  }
  return null;
}
