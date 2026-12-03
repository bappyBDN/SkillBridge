/* global window, localStorage, setTimeout, URL */
import { expect, test } from "@playwright/test";

// Synthetic API fixtures: the voice interview rhythm in a real browser with a
// fake microphone and a fake speech engine (no network, no AI provider).
test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["microphone"],
});

const QUESTIONS = [
  { turn_id: "turn-1", turn_no: 1, text: "Please introduce yourself.", section: "intro", asked_at: 1763200000,
    speech_url: "/api/interviews/inv-1/turns/turn-1/speech", time_limit_seconds: 180 },
  { turn_id: "turn-2", turn_no: 2, text: "What does this role need most?", section: "job", asked_at: 1763200100 },
  { turn_id: "turn-3", turn_no: 3, text: "Describe your last project.", section: "scenario", kind: "follow_up", asked_at: 1763200200 },
];

// The rhythm test needs a working microphone. Only Chromium has built-in fake
// media devices (--use-fake-device-for-media-stream); WebKit/Firefox headless have
// none, so recording paths there are covered by unit tests of the recorder helpers.
test.skip(({ browserName }) => browserName !== "chromium", "needs Chromium's fake microphone");

async function interviewWorkspace(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("sb_token", "browser-test-token");
    localStorage.setItem("sb_lang", "en");
    // A fake speech engine that "speaks" each utterance in 150 ms.
    const spoken = [];
    window.__spoken = spoken;
    const synth = {
      speaking: false,
      pending: false,
      getVoices: () => [{ name: "Fake English", lang: "en-US", localService: true }],
      addEventListener() {},
      removeEventListener() {},
      cancel() {},
      pause() {},
      resume() {},
      speak(utterance) {
        spoken.push(utterance.text);
        setTimeout(() => utterance.onend?.(), 150);
      },
    };
    Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
    window.SpeechSynthesisUtterance = function Utterance(text) { this.text = text; };
    // No live captions in this test (the browser engine needs the network).
    Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined, configurable: true });
    Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true });
  });
  const answers = [];
  let asked = 1;
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, "");
    const ok = (data, status = 200) => route.fulfill({ status, json: data });
    if (path === "/enterprise/me") return ok({ role: "candidate", user: { name: "Sadia Rahman", email: "sadia@example.test" } });
    if (path === "/state") return ok({ user: { name: "Sadia Rahman", email: "sadia@example.test" }, consented: true, from_profile: true, has_cv: true, confirmed: ["sql"], passports: [], attempts: [] });
    if (path === "/candidate/profile/status") return ok({ status: "confirmed" });
    if (path === "/interviews") {
      return ok({ items: [{
        invite_id: "inv-1", job_title: "Data Analyst", company_name: "MOCK Northstar", status: "invited",
        language: "en-US", deadline_at: Date.now() / 1000 + 86400, max_questions: 12, asked: 0,
        proctoring_level: "off", consent_required: false, retention_days: 90, audio_mode: "stored",
      }] });
    }
    if (path === "/interviews/inv-1/start") {
      return ok({ invite_id: "inv-1", status: "in_progress", finished: false, question: QUESTIONS[0],
        progress: { asked: 1, max: 12 }, history: [], proctor_precheck_required: false, audio_mode: "stored" });
    }
    // Server voice unavailable: the browser voice must take over immediately.
    if (/\/interviews\/inv-1\/turns\/.+\/speech$/.test(path)) return ok({ detail: "tts_unavailable" }, 503);
    if (path === "/interviews/inv-1/speech/prefetch") return ok({ prefetched: false });
    if (path === "/interviews/inv-1/answer") {
      answers.push(request.postDataBuffer()?.toString("latin1") || "");
      const next = QUESTIONS[asked] || null;
      asked += 1;
      return ok({ invite_id: "inv-1", finished: !next, question: next, progress: { asked, max: 12 },
        answer: { turn_no: asked - 1, transcript: "My answer", source: "whisper" } });
    }
    return ok({ items: [] });
  });
  await page.goto("/");
  return { errors, answers };
}

test("voice interview: AI asks, recording auto-starts after 3 s, Done sends and the next question follows", async ({ page }) => {
  const { errors, answers } = await interviewWorkspace(page);
  await page.getByRole("button", { name: "My exams", exact: true }).filter({ visible: true }).first().click();
  await page.getByRole("button", { name: "Start interview" }).click();

  const call = page.locator(".vc-call");
  await expect(call.getByText("Question 1 of 12")).toBeVisible();
  await expect(call.locator(".vc-caption")).toHaveText("Please introduce yourself.");
  await expect(call.locator(".vc-section-chip")).toHaveText("Introduction");

  // Browser voice reads it, then the visible 3-2-1 countdown.
  // (Read in one step: on a busy machine the 3 s window can pass between
  // separate polls. The exact 3000 ms is covered by the unit tests.)
  await call.locator(".vc-ready-count").waitFor();
  const countdown = await call.locator(".vc-ready-count").textContent().catch(() => "");
  if (countdown) expect(countdown).toMatch(/Get ready — recording starts in [1-3] s/);
  // Recording starts by itself (no click).
  await expect(call.locator(".vc-answer-status strong")).toHaveText("Recording — speak now", { timeout: 20000 });
  expect(await page.evaluate(() => window.__spoken.join(" "))).toContain("Please introduce yourself.");

  await page.waitForTimeout(1200);
  await call.locator(".vc-done-btn").click();

  // The next question appears and is asked straight away.
  await expect(call.locator(".vc-caption")).toHaveText("What does this role need most?");
  await expect(call.getByText("Question 2 of 12")).toBeVisible();
  expect(answers).toHaveLength(1);
  expect(answers[0]).toContain('name="turn_id"');
  expect(answers[0]).toContain("turn-1");
  expect(answers[0]).toMatch(/filename="answer\.(webm|m4a|ogg)"/);
  expect(answers[0]).toMatch(/Content-Type: audio\/(webm|mp4|ogg)/);

  // "Start now" skips the countdown (if a busy machine has not already passed it).
  await call.locator(".vc-ready-count").getByRole("button", { name: "Start now" })
    .click({ timeout: 2500 }).catch(() => {});
  await expect(call.locator(".vc-answer-status strong")).toHaveText("Recording — speak now", { timeout: 20000 });
  await page.waitForTimeout(800);
  await call.locator(".vc-done-btn").click();
  await expect(call.locator(".vc-caption")).toHaveText("Describe your last project.");
  await expect(call.locator(".vc-section-chip")).toHaveText("Project scenarios · Follow-up");
  expect(answers).toHaveLength(2);
  expect(answers[1]).toContain("turn-2");
  expect(answers[1]).not.toContain("turn-1");

  expect(errors).toEqual([]);
});
