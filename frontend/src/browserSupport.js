/**
 * Browser feature helpers shared by the exam, dialogs and the app shell.
 *
 * Everything here is feature detection (never user-agent sniffing for
 * behaviour); the user-agent is read only to label integrity-event metadata so
 * reviewers can calibrate (BRW-13), never to decide anything automatically.
 */

/* ---------- native <dialog> (BRW-11) ---------- */

// Safari/WebKit does not focus a button when it is clicked, so at the moment a
// dialog opens document.activeElement is <body> and focus could not return to
// the control that opened it. Remember the last pointer-activated control.
// WebKit leaves focus on whatever was focused before, so a control activated
// in the last moment wins over document.activeElement.
let lastActivated = null;
let lastActivatedAt = 0;
if (typeof document !== "undefined") {
  const remember = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const control = target?.closest("button, a[href], [role='button'], input, select, textarea, summary, [tabindex]");
    if (!control) return;
    lastActivated = control;
    lastActivatedAt = Date.now();
  };
  document.addEventListener("pointerdown", remember, true);
  document.addEventListener("click", remember, true);
}

/** The control that opened a dialog: the control just clicked, else the focused element. */
export function dialogOpener() {
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (lastActivated && lastActivated.isConnected && Date.now() - lastActivatedAt < 1000) return lastActivated;
  return active;
}

/** Open a <dialog> modally, falling back to the `open` attribute. */
export function showDialog(dialog) {
  if (!dialog || dialog.open) return;
  try {
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
      return;
    }
  } catch { /* not connected yet, or already open */ }
  dialog.setAttribute("open", "");
}

export function closeDialog(dialog) {
  if (!dialog) return;
  if (typeof dialog.close === "function") {
    try { dialog.close(); return; } catch { /* fall through */ }
  }
  dialog.removeAttribute("open");
}

/* ---------- fullscreen shim (BRW-04) ---------- */

/** The element currently in full-screen, with the WebKit prefix fallback. */
export function fullscreenElement(doc = typeof document !== "undefined" ? document : null) {
  if (!doc) return null;
  return doc.fullscreenElement || doc.webkitFullscreenElement || null;
}

export function fullscreenSupported(doc = typeof document !== "undefined" ? document : null) {
  const el = doc?.documentElement;
  return Boolean(el && (typeof el.requestFullscreen === "function" || typeof el.webkitRequestFullscreen === "function"));
}

/** Request full-screen on `element`. Always resolves to a Promise. */
export function requestFullscreen(element = typeof document !== "undefined" ? document.documentElement : null, options) {
  if (!element) return Promise.reject(new Error("fullscreen_unsupported"));
  try {
    if (typeof element.requestFullscreen === "function") return Promise.resolve(element.requestFullscreen(options));
    if (typeof element.webkitRequestFullscreen === "function") {
      // Older WebKit returns undefined and reports the result via events.
      return Promise.resolve(element.webkitRequestFullscreen());
    }
  } catch (error) {
    return Promise.reject(error);
  }
  return Promise.reject(new Error("fullscreen_unsupported"));
}

/** Leave full-screen if the page is in it. Never throws. */
export function exitFullscreen(doc = typeof document !== "undefined" ? document : null) {
  if (!doc || !fullscreenElement(doc)) return Promise.resolve();
  try {
    if (typeof doc.exitFullscreen === "function") return Promise.resolve(doc.exitFullscreen()).catch(() => {});
    if (typeof doc.webkitExitFullscreen === "function") return Promise.resolve(doc.webkitExitFullscreen());
  } catch { /* ignore */ }
  return Promise.resolve();
}

/** Subscribe to full-screen changes (standard + WebKit). Returns an unsubscribe function. */
export function onFullscreenChange(handler, doc = typeof document !== "undefined" ? document : null) {
  if (!doc) return () => {};
  doc.addEventListener("fullscreenchange", handler);
  doc.addEventListener("webkitfullscreenchange", handler);
  return () => {
    doc.removeEventListener("fullscreenchange", handler);
    doc.removeEventListener("webkitfullscreenchange", handler);
  };
}

/* ---------- media devices (BRW-07) ---------- */

export function mediaDevicesAvailable(nav = typeof navigator !== "undefined" ? navigator : null) {
  return typeof nav?.mediaDevices?.getUserMedia === "function";
}

export function screenCaptureAvailable(nav = typeof navigator !== "undefined" ? navigator : null) {
  return typeof nav?.mediaDevices?.getDisplayMedia === "function";
}

/** Error thrown when the browser exposes no camera/microphone API here. */
export class MediaUnavailableError extends Error {
  constructor() {
    super("media_devices_unavailable");
    this.name = "MediaUnavailableError";
    this.code = "media_devices_unavailable";
  }
}

/** navigator.mediaDevices.getUserMedia with a feature check. */
export function getUserMediaSafe(constraints, nav = typeof navigator !== "undefined" ? navigator : null) {
  if (!mediaDevicesAvailable(nav)) return Promise.reject(new MediaUnavailableError());
  return nav.mediaDevices.getUserMedia(constraints);
}

/* ---------- entire-screen check (BRW-02) ---------- */

/** Whether this browser can report which surface (monitor/window/tab) was shared. */
export function displaySurfaceReportable(nav = typeof navigator !== "undefined" ? navigator : null) {
  try {
    return Boolean(nav?.mediaDevices?.getSupportedConstraints?.()?.displaySurface);
  } catch {
    return false;
  }
}

/**
 * getDisplayMedia options. Chromium honours the `displaySurface: "monitor"`
 * and `selfBrowserSurface: "exclude"` hints; other engines ignore them.
 */
export function displayMediaOptions(nav = typeof navigator !== "undefined" ? navigator : null) {
  const video = displaySurfaceReportable(nav) ? { displaySurface: "monitor" } : true;
  const options = { video, audio: false };
  if (displaySurfaceReportable(nav)) {
    options.selfBrowserSurface = "exclude";
    options.surfaceSwitching = "exclude";
    options.monitorTypeSurfaces = "include";
  }
  return options;
}

/**
 * The surface the candidate shared: "monitor" | "window" | "browser" |
 * "unverified". "unverified" means the browser cannot tell us; it is an
 * advisory flag for human review, never a failure.
 */
export function sharedDisplaySurface(stream, nav = typeof navigator !== "undefined" ? navigator : null) {
  const track = stream?.getVideoTracks?.()[0];
  let surface;
  try { surface = track?.getSettings?.().displaySurface; } catch { surface = undefined; }
  if (!displaySurfaceReportable(nav) || !surface) return "unverified";
  return surface;
}

/* ---------- device class (BRW-12) ---------- */

/**
 * True for phones and tablets, including iPadOS (which reports a Mac user
 * agent) and Android "desktop site" mode, using touch-point detection.
 */
export function isMobileOrTablet(nav = typeof navigator !== "undefined" ? navigator : null, win = typeof window !== "undefined" ? window : null) {
  if (!nav) return false;
  const ua = String(nav.userAgent || "");
  if (nav.userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini|IEMobile/i.test(ua)) return true;
  // iPadOS 13+ pretends to be a Mac; real Macs report 0 touch points.
  if (/Macintosh/i.test(ua) && Number(nav.maxTouchPoints) > 1) return true;
  // Touch-only devices with no fine pointer (Android desktop-site mode).
  try {
    if (Number(nav.maxTouchPoints) > 1 && win?.matchMedia?.("(pointer: coarse)").matches && !win.matchMedia("(any-pointer: fine)").matches) return true;
  } catch { /* ignore */ }
  return false;
}

/* ---------- integrity-event context (BRW-13) ---------- */

/** Coarse browser family, for reviewer calibration only. */
export function browserFamily(nav = typeof navigator !== "undefined" ? navigator : null) {
  const ua = String(nav?.userAgent || "");
  if (/Edg\//.test(ua)) return "edge";
  if (/OPR\//.test(ua)) return "opera";
  if (/SamsungBrowser\//.test(ua)) return "samsung";
  if (/Firefox\/|FxiOS\//.test(ua)) return "firefox";
  if (/CriOS\//.test(ua)) return "chrome-ios";
  if (/Chrome\//.test(ua) || /Chromium\//.test(ua)) return "chrome";
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return "safari";
  return "other";
}

export function keyboardLockAvailable(nav = typeof navigator !== "undefined" ? navigator : null) {
  return typeof nav?.keyboard?.lock === "function";
}

/** Metadata merged into every exam integrity event. */
export function browserContext(nav = typeof navigator !== "undefined" ? navigator : null) {
  return { browser_family: browserFamily(nav), keyboard_lock: keyboardLockAvailable(nav) };
}

/* ---------- supported-browser floor (BRW-11) ---------- */

/**
 * Feature checks matching the build target (Chrome/Edge 111, Firefox 121,
 * Safari 16.4). Returns the list of missing features; empty means supported.
 */
export function missingBrowserFeatures(win = typeof window !== "undefined" ? window : null) {
  if (!win) return [];
  const missing = [];
  const css = win.CSS;
  const supports = (rule) => {
    try { return Boolean(css?.supports?.(rule)); } catch { return false; }
  };
  if (!supports("color: color-mix(in srgb, red 50%, blue)")) missing.push("color-mix");
  if (!supports("selector(:has(a))")) missing.push(":has()");
  if (typeof win.HTMLDialogElement !== "function" || typeof win.HTMLDialogElement.prototype.showModal !== "function") missing.push("dialog");
  if (typeof win.structuredClone !== "function") missing.push("structuredClone");
  if (typeof Array.prototype.at !== "function") missing.push("Array.at");
  return missing;
}
