import { expect, test } from "@playwright/test";

// Browser permission APIs are mocked here: production still requires the
// candidate's own clicks and explicit approval in the browser pickers.
// Every exam is proctored, so every test uses camera + microphone fixtures.
async function examWorkspace(page, { attempts = [], denied = false, shortage = false, mobile = false, cameraDenied = false, micDenied = false, slowModels = false, remaining = 2400, noMediaDevices = false, surface = "monitor", surfaceReportable = true, failModels = false } = {}) {
  const calls = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ denied, mobile, cameraDenied, micDenied, noMediaDevices, surface, surfaceReportable }) => {
    localStorage.setItem("sb_token", "exam-setup-test");
    localStorage.setItem("sb_lang", "en");
    if (mobile) Object.defineProperty(navigator, "userAgent", { value: "Android Mobile" });
    else {
      // These flows model a desktop computer. The "mobile" Playwright project
      // emulates a touch-only device, which the app (correctly) treats as a
      // phone/tablet, so present a desktop pointer here.
      Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 0 });
      Object.defineProperty(navigator, "userAgentData", { configurable: true, get: () => undefined });
    }
    // WebKit has no navigator.userActivation in some builds; treat the mocked
    // permission calls as user-activated there.
    const activated = () => (navigator.userActivation ? navigator.userActivation.isActive : true);
    let fullscreen = null;
    window.examPermissionCalls = { share: 0, camera: 0, microphone: 0, fullscreen: 0, shareActivation: false, fullscreenActivation: false };
    Object.defineProperty(document, "fullscreenElement", { configurable: true, get: () => fullscreen });
    // Init scripts run before <html> exists, so install on the prototype.
    Element.prototype.requestFullscreen = async () => {
      window.examPermissionCalls.fullscreen++;
      window.examPermissionCalls.fullscreenActivation = activated();
      fullscreen = document.documentElement;
      document.dispatchEvent(new Event("fullscreenchange"));
    };
    document.exitFullscreen = async () => {
      fullscreen = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    };
    const streamOf = (kind) => {
      const track = new EventTarget();
      track.kind = kind;
      track.readyState = "live";
      track.muted = false;
      track.stop = () => { track.readyState = "ended"; };
      const stream = { getTracks: () => [track], getVideoTracks: () => kind === "video" ? [track] : [], getAudioTracks: () => kind === "audio" ? [track] : [] };
      if (kind === "video") window.stopExamCamera = () => { track.stop(); track.dispatchEvent(new Event("ended")); };
      return stream;
    };
    // Synthetic media/model fixtures verify workflow, not real AI accuracy.
    const streams = new WeakMap();
    Object.defineProperty(HTMLMediaElement.prototype, "srcObject", { configurable: true, get() { return streams.get(this); }, set(value) { streams.set(this, value); } });
    Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 4 });
    Object.defineProperty(HTMLMediaElement.prototype, "currentTime", { configurable: true, get: () => performance.now() / 1000 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get: () => 640 });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { configurable: true, get: () => 480 });
    HTMLMediaElement.prototype.play = async () => {};
    HTMLMediaElement.prototype.pause = () => {};
    CanvasRenderingContext2D.prototype.drawImage = () => {};
    window.AudioContext = class extends EventTarget {
      constructor() { super(); this.state = "running"; }
      async resume() { this.state = "running"; this.dispatchEvent(new Event("statechange")); }
      async close() { this.state = "closed"; this.dispatchEvent(new Event("statechange")); }
      createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
      createAnalyser() { return { fftSize: 2048, getFloatTimeDomainData(data) { data.fill(window.mockSoundLevel || 0); } }; }
    };
    // Headless WebKit (and insecure origins) expose no navigator.mediaDevices.
    // Define it so the same fixtures run in every engine (TEST-02), unless a
    // test checks the missing-API path itself (BRW-07).
    if (noMediaDevices) {
      Object.defineProperty(Navigator.prototype, "mediaDevices", { configurable: true, get: () => undefined });
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, get: () => undefined });
      return;
    }
    if (!navigator.mediaDevices) Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: new EventTarget() });
    navigator.mediaDevices.getSupportedConstraints = () => ({ displaySurface: surfaceReportable, width: true, height: true });
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints.video) window.examPermissionCalls.camera++;
      else window.examPermissionCalls.microphone++;
      if ((constraints.video && cameraDenied) || (constraints.audio && micDenied)) throw new DOMException("MOCK permission denied", "NotAllowedError");
      return streamOf(constraints.video ? "video" : "audio");
    };
    navigator.mediaDevices.getDisplayMedia = async (options) => {
      window.examPermissionCalls.share++;
      window.examPermissionCalls.shareActivation = activated();
      window.examPermissionCalls.shareOptions = options;
      if (denied) throw new DOMException("Permission denied", "NotAllowedError");
      const track = new EventTarget();
      track.readyState = "live";
      track.getSettings = () => (surfaceReportable ? { displaySurface: surface } : {});
      track.stop = () => { track.readyState = "ended"; };
      const stream = { getVideoTracks: () => [track], getAudioTracks: () => [], getTracks: () => [track] };
      window.stopExamShare = () => { track.stop(); track.dispatchEvent(new Event("ended")); };
      return stream;
    };
  }, { denied, mobile, cameraDenied, micDenied, noMediaDevices, surface, surfaceReportable });
  const proctoring = { mode: "proctored", consent_version: "proctoring-v1", required: ["screen", "fullscreen", "camera", "microphone"], retention_days: 30, max_snapshots: 40 };
  let releaseModels = () => {};
  const modelsGate = slowModels ? new Promise((resolve) => { releaseModels = resolve; }) : Promise.resolve();
  await page.route("**/*mediapipe*tasks-vision*", async (route) => {
    await modelsGate;
    return route.fulfill({ contentType: "application/javascript", body: `
    export class FilesetResolver { static async forVisionTasks() { return {}; } }
    export class FaceLandmarker { static async createFromOptions() { if (${failModels}) throw new Error("MOCK model blocked"); return { detectForVideo() { return { faceLandmarks: Array.from({length: window.mockFaces ?? 1}, () => []) }; }, close() {} }; } }
    export class ObjectDetector { static async createFromOptions() { return { detectForVideo() { return { detections: window.mockPhone ? [{ categories: [{ categoryName: "cell phone", score: 0.88 }] }] : [] }; }, close() {} }; } }
  ` });
  });
  const state = { user: { name: "Exam Candidate", email: "exam@example.test" }, from_profile: true, consented: true, has_cv: true, confirmed: ["python"], passports: [], attempts, proctoring_policy: proctoring };
  const question = (index) => ({ id: "q-" + index, prompt: "MOCK Fundamental test question " + index, question_type: "MCQ", assessment_topic: "DSA", assessment_section: "fundamental", options: ["MOCK A", "MOCK B"], difficulty_level: "Easy", marks: 1 });
  const allQuestions = Array.from({ length: 40 }, (_, i) => question(i));
  const initial = { attempt_id: "active-exam", kind: "pre", status: "active", mode: "initial_cv_fundamentals", graphrag: true, blueprint_id: "initial-bp", session_id: "synthetic-session-long-enough", last_event_seq: 0, remaining, duration_seconds: 2400, total: 40, answered: 0, question_index: 0, question: allQuestions[0], all_questions: allQuestions, answers: {}, navigator: allQuestions.map((q, i) => ({ id: q.id, number: i + 1, type: "MCQ", topic: "DSA" })), proctoring };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, "");
    let body;
    try { body = request.postDataJSON(); } catch { body = null; }
    calls.push({ path, body, method: request.method(), ...(path.endsWith("/evidence") ? { form: request.postData() } : {}) });
    const ok = (data) => route.fulfill({ json: data });
    if (path === "/enterprise/me") return ok({ role: "candidate", user: state.user });
    if (path === "/state") return ok(state);
    if (path === "/candidate/profile/status") return ok({ status: "confirmed" });
    if (path === "/job") return ok({ job: { title: "MOCK role", preferred: [] }, gap: [] });
    if (path === "/skill-journey") return ok({ journey: [] });
    if (path === "/assessment/initial-blueprint" || path === "/assessment/blueprint") return ok(shortage
      ? { status: "question_bank_incomplete", shortages: [{ topic: "DSA" }], message: "MOCK bank needs more approved questions." }
      : { status: "ready", blueprint_id: path.includes("initial") ? "initial-bp" : "profile-bp" });
    if (path === "/attempts" && request.method() === "POST") return ok(initial);
    if (path.endsWith("/evidence")) return ok({ ok: true, evidence_id: "MOCK-snapshot" });
    if (path === "/attempts/active-exam/quit") { state.attempts = []; return ok({ status: "quit" }); }
    if (path === "/attempts/active-exam/answer") return ok({ ...initial, answers: { [body.question_id]: body.answer }, answered: 1 });
    if (path === "/attempts/active-exam/result") return route.fulfill({ status: 409, json: { detail: "result_awaiting_review" } });
    if (path === "/attempts/active-exam/submit") {
      state.attempts = [{ id: "active-exam", kind: "pre", status: "done", overall: null, review_decision: null, finalized: false, finished: 1763300000 }];
      return ok({ ...initial, status: "done", remaining: 0 });
    }
    return ok({ items: [] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Search workspace", exact: true }).click();
  await page.getByRole("textbox", { name: "Search pages" }).fill("journey");
  await page.keyboard.press("Enter");
  if (attempts.some((attempt) => attempt.status === "done")) await page.locator(".steps").getByRole("button", { name: /Profile retake/ }).click();
  return { calls, errors, releaseModels };
}

async function shareAndFullscreen(page) {
  await page.getByRole("button", { name: "Enable screen sharing", exact: true }).click();
  await expect(page.getByRole("button", { name: "Screen sharing active", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Enter full-screen", exact: true }).click();
  await expect(page.getByRole("button", { name: "Full-screen mode active", exact: true })).toBeVisible();
}

// Consent, camera, microphone, identity outcome, then screen + full-screen.
async function permissions(page) {
  await page.getByLabel(/I consent to this exam monitoring/).check();
  await page.getByRole("button", { name: "Enable camera", exact: true }).click();
  await expect(page.getByRole("button", { name: "Camera active", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Enable microphone", exact: true }).click();
  await expect(page.getByRole("button", { name: "Microphone active", exact: true })).toBeVisible();
  await page.getByLabel(/If the comparison is unavailable/).check();
  await shareAndFullscreen(page);
}

test("every exam requires consent, camera, microphone, identity, screen and full-screen", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page);
  const start = page.getByRole("button", { name: "Start Initial exam · 40 minutes", exact: true });
  await expect(page.getByRole("button", { name: "Enable camera", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Enable microphone", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Enable screen sharing", exact: true })).toBeDisabled();
  await expect(start).toBeDisabled();
  await permissions(page);
  await expect(start).toBeEnabled();
  await start.click();
  await expect(page.getByRole("heading", { name: "MOCK Fundamental test question 0" })).toBeVisible();
  const request = calls.find((call) => call.path === "/attempts");
  expect(request.body.blueprint_id).toBe("initial-bp");
  expect(request.body.proctoring_ready).toEqual({ screen: true, fullscreen: true, camera: true, microphone: true });
  expect(request.body.proctoring_consent).toBe("proctoring-v1");
  expect(request.body.identity_status).toBe("needs_review");
  expect(calls.filter((call) => call.path === "/assessment/blueprint")).toHaveLength(0);
  const events = calls.filter((call) => call.path.endsWith("/event")).map((call) => call.body.type);
  expect(events).toEqual(expect.arrayContaining(["screen_share_started", "fullscreen_enter", "camera_started", "microphone_started"]));
  const used = await page.evaluate(() => window.examPermissionCalls);
  expect(used.camera).toBe(1);
  expect(used.microphone).toBe(1);
  expect(used.shareActivation && used.fullscreenActivation).toBe(true);
  // The exam room shows the live camera and every monitoring flag.
  await expect(page.getByText("Local AI monitoring active", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Questions" })).toHaveCount(0);
  const flags = page.locator(".exam3-flag-list");
  for (const label of ["Camera", "Microphone", "Face verification", "Face", "Phone", "Voice", "Screen share", "Full screen", "Tab focus", "Copy / paste"]) {
    await expect(flags.getByText(label, { exact: true })).toBeVisible();
  }
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Quit assessment", exact: true }).click();
  await expect(page.locator("body")).not.toHaveClass(/exam-live/);
  expect(errors).toEqual([]);
});

test("Start stays locked until the on-device AI models have loaded", async ({ page }) => {
  const { releaseModels } = await examWorkspace(page, { slowModels: true });
  await expect(page.getByText("Loading face & phone detection…")).toBeVisible();
  await permissions(page);
  const start = page.getByRole("button", { name: "Start Initial exam · 40 minutes" });
  await expect(start).toBeDisabled();
  await expect(page.getByText(/Still required: AI models loaded/)).toBeVisible();
  releaseModels();
  await expect(page.getByText("Face & phone detection ready")).toBeVisible();
  await expect(start).toBeEnabled();
});

test("stopping share or exiting fullscreen disables Start until restored", async ({ page }) => {
  await examWorkspace(page);
  await permissions(page);
  const start = page.getByRole("button", { name: "Start Initial exam · 40 minutes" });
  await expect(start).toBeEnabled();
  await page.evaluate(() => window.stopExamShare());
  await expect(start).toBeDisabled();
  await page.getByRole("button", { name: "Enable screen sharing", exact: true }).click();
  await expect(start).toBeEnabled();
  await page.evaluate(() => document.exitFullscreen());
  await expect(start).toBeDisabled();
  await page.getByRole("button", { name: "Enter full-screen", exact: true }).click();
  await expect(start).toBeEnabled();
});

test("denied sharing gives an actionable message and never starts an attempt", async ({ page }) => {
  const { calls } = await examWorkspace(page, { denied: true });
  await page.getByLabel(/I consent to this exam monitoring/).check();
  await page.getByRole("button", { name: "Enable screen sharing", exact: true }).click();
  await expect(page.getByText(/Screen sharing was cancelled or denied/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Initial exam · 40 minutes" })).toBeDisabled();
  expect(calls.filter((call) => call.path === "/attempts")).toHaveLength(0);
});

test("Profile exam is the retake even after a completed previous retake", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page, { attempts: [
    { id: "first", kind: "pre", status: "done", finalized: true, review_decision: "approved" },
    { id: "previous-retake", kind: "post", status: "done", finalized: true, review_decision: "approved" },
  ] });
  await expect(page.getByRole("heading", { name: "Profile retake exam", exact: true })).toBeVisible();
  await permissions(page);
  await page.getByRole("button", { name: "Start Profile retake exam", exact: true }).click();
  await expect(page.getByRole("heading", { name: "MOCK Fundamental test question 0" })).toBeVisible();
  expect(calls.find((call) => call.path === "/attempts").body.blueprint_id).toBe("profile-bp");
  expect(calls.filter((call) => call.path === "/assessment/initial-blueprint")).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("resume skips blueprint generation and preserves the saved attempt", async ({ page }) => {
  const { calls } = await examWorkspace(page, { attempts: [{ id: "active-exam", kind: "pre", status: "active", proctoring: { mode: "proctored", consent_version: "proctoring-v1" } }] });
  await permissions(page);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(page.getByRole("heading", { name: "MOCK Fundamental test question 0" })).toBeVisible();
  const body = calls.find((call) => call.path === "/attempts").body;
  expect(body.resume_attempt_id).toBe("active-exam");
  expect(body.proctoring_ready).toEqual({ screen: true, fullscreen: true, camera: true, microphone: true });
  expect(calls.filter((call) => call.path.startsWith("/assessment/") && call.method === "POST")).toHaveLength(0);
});

test("bank shortages do not silently substitute the old adaptive exam", async ({ page }) => {
  const { calls } = await examWorkspace(page, { shortage: true });
  await permissions(page);
  await page.getByRole("button", { name: "Start Initial exam · 40 minutes" }).click();
  await expect(page.getByText("MOCK bank needs more approved questions.")).toBeVisible();
  expect(calls.filter((call) => call.path === "/attempts")).toHaveLength(0);
});

test("Profile retake shortages also stop instead of substituting another exam", async ({ page }) => {
  const { calls } = await examWorkspace(page, { shortage: true, attempts: [
    { id: "first", kind: "pre", status: "done", finalized: true, review_decision: "approved" },
  ] });
  await permissions(page);
  await page.getByRole("button", { name: "Start Profile retake exam", exact: true }).click();
  await expect(page.getByText("MOCK bank needs more approved questions.")).toBeVisible();
  expect(calls.filter((call) => call.path === "/attempts")).toHaveLength(0);
});

test("mobile user agents cannot begin a desktop-only assessment", async ({ page }) => {
  await examWorkspace(page, { mobile: true });
  await permissions(page);
  await expect(page.getByRole("button", { name: "Start Initial exam · 40 minutes" })).toBeDisabled();
  await expect(page.getByText("✕ Desktop device required", { exact: true })).toBeVisible();
});

test("a stopped camera pauses answering but Quit always works", async ({ page }) => {
  const { errors } = await examWorkspace(page);
  await permissions(page);
  await page.getByRole("button", { name: "Start Initial exam · 40 minutes" }).click();
  await expect(page.getByText("Local AI monitoring active", { exact: true })).toBeVisible();
  await page.evaluate(() => window.stopExamCamera());
  await expect(page.getByText(/Assessment controls are paused/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit assessment", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Quit assessment", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Restore camera", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("sound, face and phone observations produce flags and linked camera/screen evidence", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page);
  await permissions(page);
  await page.getByRole("button", { name: "Start Initial exam · 40 minutes" }).click();
  await expect(page.getByText("Local AI monitoring active", { exact: true })).toBeVisible();
  await page.evaluate(() => { window.mockSoundLevel = .12; window.mockFaces = 0; window.mockPhone = true; });
  for (const type of ["ai_audio_level", "ai_no_face", "ai_phone_detected"]) {
    await expect.poll(() => calls.some((call) => call.path.endsWith("/event") && call.body?.type === type)).toBe(true);
    await expect.poll(() => calls.filter((call) => call.path.endsWith("/evidence") && call.form.includes(`\r\n\r\n${type}\r\n`)).length).toBe(2);
  }
  expect(calls.some((call) => call.path.endsWith("/evidence") && call.form.includes("\r\n\r\nscreen\r\n"))).toBe(true);
  const flags = page.locator(".exam3-flag-list");
  await expect(flags.getByText("No face", { exact: true })).toBeVisible();
  await expect(flags.getByText("Possible phone", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("denying the mandatory camera or microphone blocks start without opening an attempt", async ({ page }) => {
  const { calls } = await examWorkspace(page, { micDenied: true });
  await page.getByLabel(/I consent to this exam monitoring/).check();
  await page.getByRole("button", { name: "Enable microphone", exact: true }).click();
  await expect(page.getByText(/Microphone access was denied/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Initial exam · 40 minutes" })).toBeDisabled();
  expect(calls.some((call) => call.path === "/attempts")).toBe(false);
});

test("leaving full-screen locks the exam behind an overlay and paste is blocked and recorded", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page);
  await permissions(page);
  await page.getByRole("button", { name: "Start Initial exam · 40 minutes" }).click();
  await expect(page.getByRole("heading", { name: "MOCK Fundamental test question 0" })).toBeVisible();
  await page.evaluate(() => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
  });
  await expect.poll(() => calls.some((call) => call.path.endsWith("/event") && call.body?.type === "paste")).toBe(true);
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(page.getByRole("heading", { name: "You left full-screen" })).toBeVisible();
  await page.getByRole("button", { name: "Return to full-screen exam" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("when the timer reaches zero the last answer is saved and the attempt is submitted", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page, { remaining: 6 });
  await permissions(page);
  await page.getByRole("button", { name: "Start Initial exam · 40 minutes" }).click();
  await page.locator(".exam3-opt").nth(1).click();
  await expect(page.getByRole("alertdialog", { name: "Time is up" }).or(page.locator(".exam3"))).toBeVisible();
  await expect.poll(() => calls.some((call) => call.path === "/attempts/active-exam/submit"), { timeout: 20000 }).toBe(true);
  const saved = calls.find((call) => call.path === "/attempts/active-exam/answer");
  expect(saved?.body).toEqual({ question_id: "q-0", answer: "MOCK B" });
  expect(calls.findIndex((call) => call.path === "/attempts/active-exam/answer"))
    .toBeLessThan(calls.findIndex((call) => call.path === "/attempts/active-exam/submit"));
  await expect(page.locator(".exam3")).toHaveCount(0);
  await expect(page.getByText(/still being reviewed by a person/).first()).toBeVisible();
  await expect(page.getByText("result_awaiting_review", { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a browser without camera/microphone APIs gets a friendly message, never an engine error (BRW-07)", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page, { noMediaDevices: true });
  await expect(page.getByTestId("media-unavailable")).toContainText("secure (https) connection");
  await page.getByLabel(/I consent to this exam monitoring/).check();
  await page.getByRole("button", { name: "Enable camera", exact: true }).click();
  await expect(page.locator(".err").filter({ hasText: /secure \(https\) connection/ })).toBeVisible();
  await expect(page.getByText(/undefined is not an object|Cannot read properties of undefined/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Start Initial exam · 40 minutes" })).toBeDisabled();
  expect(calls.some((call) => call.path === "/attempts")).toBe(false);
  expect(errors).toEqual([]);
});

test("an entire-screen share that the browser cannot verify is accepted as an advisory flag (BRW-02)", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page, { surfaceReportable: false });
  await permissions(page);
  await expect(page.getByText(/could not confirm that the entire screen is shared/)).toBeVisible();
  await page.getByRole("button", { name: "Start Initial exam · 40 minutes" }).click();
  await expect(page.getByRole("heading", { name: "MOCK Fundamental test question 0" })).toBeVisible();
  const share = calls.find((call) => call.path.endsWith("/event") && call.body?.type === "screen_share_started");
  expect(share.body.metadata.surface).toBe("unverified");
  expect(typeof share.body.metadata.browser_family).toBe("string");
  expect(typeof share.body.metadata.keyboard_lock).toBe("boolean");
  expect(errors).toEqual([]);
});

test("sharing a single window is refused with an actionable message (BRW-02)", async ({ page }) => {
  await examWorkspace(page, { surface: "window" });
  await page.getByLabel(/I consent to this exam monitoring/).check();
  await page.getByRole("button", { name: "Enable screen sharing", exact: true }).click();
  await expect(page.getByText(/Share your entire screen/).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Enable screen sharing", exact: true })).toBeVisible();
  const options = await page.evaluate(() => window.examPermissionCalls.shareOptions);
  expect(options.video.displaySurface).toBe("monitor");
  expect(options.selfBrowserSurface).toBe("exclude");
});

test("if the on-device vision models cannot load, the exam can still start and a person reviews (BRW-05)", async ({ page }) => {
  const { calls, errors } = await examWorkspace(page, { failModels: true });
  await expect(page.getByText(/Face & phone detection unavailable/)).toBeVisible();
  await permissions(page);
  const start = page.getByRole("button", { name: "Start Initial exam · 40 minutes" });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(page.getByRole("heading", { name: "MOCK Fundamental test question 0" })).toBeVisible();
  await expect.poll(() => calls.some((call) => call.path.endsWith("/event") && call.body?.type === "ai_model_unavailable" && call.body?.metadata?.reason === "vision_unavailable")).toBe(true);
  expect(errors).toEqual([]);
});

test("the exam-lock overlay takes focus and makes the exam behind it inert (A11Y-03)", async ({ page }) => {
  await examWorkspace(page);
  await permissions(page);
  await page.getByRole("button", { name: "Start Initial exam · 40 minutes" }).click();
  await expect(page.getByRole("heading", { name: "MOCK Fundamental test question 0" })).toBeVisible();
  await page.evaluate(() => document.exitFullscreen());
  const overlay = page.getByRole("alertdialog");
  await expect(overlay).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".exam-lock-overlay")))).toBe(true);
  expect(await page.evaluate(() => Boolean(document.querySelector(".exam3-main")?.closest("[inert]")))).toBe(true);
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".exam-lock-overlay")))).toBe(true);
  }
  await page.getByRole("button", { name: "Return to full-screen exam" }).click();
  await expect(overlay).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelectorAll("[inert]").length)).toBe(0);
});

test("phones and tablets see the desktop requirement on the dashboard before any exam (BRW-12)", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("sb_token", "exam-setup-test");
    localStorage.setItem("sb_lang", "en");
    // iPadOS reports a Mac user agent; touch points reveal the tablet.
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15" });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 });
  });
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    if (path === "/enterprise/me") return route.fulfill({ json: { role: "candidate" } });
    if (path === "/state") return route.fulfill({ json: { user: { name: "Tablet Candidate", email: "t@example.test" }, consented: true, has_cv: true, confirmed: ["python"], passports: [], attempts: [] } });
    if (path === "/candidate/profile/status") return route.fulfill({ json: { status: "confirmed" } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/");
  await expect(page.getByTestId("desktop-requirement")).toContainText("desktop or laptop");
});
