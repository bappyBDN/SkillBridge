import { expect, test } from "@playwright/test";
import { DOC_TOURS, DOC_AI_FLOWS } from "../../src/docsContent.js";

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("landing Docs button opens a reloadable public /doc page and home links keep auth routes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Docs", exact: true }).click();
  await expect(page).toHaveURL(/\/doc$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Real skills.");
  await page.reload();
  await expect(page).toHaveTitle(/Product guide.*TalentForge/);
  await expect(page.getByRole("navigation", { name: "Guide navigation" }).getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/#signin");
  await expect(page.getByRole("navigation", { name: "Guide navigation" }).getByRole("link", { name: "Get started" })).toHaveAttribute("href", "/#signup");
  await page.getByRole("navigation", { name: "Guide navigation" }).getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Sign in to TalentForge" })).toBeVisible();
});

test("both complete tours work without APIs, credentials, permissions or persisted changes", async ({ page }) => {
  const apiCalls = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/**", route => { apiCalls.push(route.request().url()); return route.abort(); });
  await page.addInitScript(() => {
    localStorage.setItem("sb_token", "existing-session-must-not-change");
    window.__docPermissionCalls = 0;
    const refuse = () => { window.__docPermissionCalls += 1; return Promise.reject(new Error("Simulation must not request devices")); };
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = refuse;
      navigator.mediaDevices.getDisplayMedia = refuse;
    }
  });
  await page.goto("/doc/");
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  const tour = page.getByTestId("docs-tour");
  await expect(page.getByText("MOCK · Interactive simulation.", { exact: true })).toBeVisible();
  for (const role of ["candidate", "company"]) {
    await tour.getByRole("button", { name: role === "candidate" ? "For candidates" : "For companies", exact: true }).click();
    const steps = DOC_TOURS[role];
    for (let i = 0; i < steps.length; i++) {
      await expect(tour.getByRole("heading", { level: 3 })).toHaveText(steps[i].title);
      await tour.getByRole("button", { name: steps[i].action, exact: true }).click();
      await expect(tour.getByRole("status")).toContainText("MOCK");
      if (["verification", "publish"].includes(steps[i].id)) {
        await expect(tour.getByRole("status")).toContainText(/pending|awaits/);
        await tour.getByRole("button", { name: "Simulate admin approval", exact: true }).click();
        await expect(tour.getByRole("status")).toContainText(/verified by an admin|approved by an admin/);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `No overflow: ${role}/${steps[i].id}`).toBe(true);
      await tour.getByRole("button", { name: i === steps.length - 1 ? "Restart tour" : "Next step", exact: true }).click();
    }
    await expect(tour.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
  }
  expect(apiCalls).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => window.__docPermissionCalls)).toBe(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
});

test("result sharing changes only the simulated employer view and reset clears it", async ({ page }) => {
  await page.goto("/doc#explore");
  const tour = page.getByTestId("docs-tour");
  await tour.getByRole("button", { name: /Apply with control/ }).click();
  const sharing = tour.getByRole("checkbox", { name: /Share my released assessment results/ });
  await expect(sharing).not.toBeChecked();
  await expect(tour.locator(".dg-employer-view")).toContainText("Hidden");
  await sharing.check();
  await expect(tour.locator(".dg-employer-view")).toContainText("Shared with consent");
  await sharing.uncheck();
  await expect(tour.locator(".dg-employer-view")).toContainText("Hidden");
  await sharing.check();
  await tour.getByRole("button", { name: "Reset", exact: true }).click();
  await tour.getByRole("button", { name: /Apply with control/ }).click();
  await expect(sharing).not.toBeChecked();
});

test("tour play, pause, manual selection and reset are predictable", async ({ page }) => {
  await page.clock.install();
  await page.goto("/doc#explore");
  const tour = page.getByTestId("docs-tour");
  await tour.getByRole("button", { name: "Play tour", exact: true }).click();
  await page.clock.fastForward(8100);
  await expect(tour.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
  await tour.getByRole("button", { name: "Pause tour", exact: true }).click();
  await page.clock.fastForward(16000);
  await expect(tour.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
  await tour.getByRole("button", { name: "Play tour", exact: true }).click();
  await tour.getByRole("button", { name: /Human review/ }).click();
  await expect(tour.getByRole("button", { name: "Play tour", exact: true })).toHaveAttribute("aria-pressed", "false");
  await tour.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(tour.getByRole("button", { name: "Previous", exact: true })).toBeDisabled();
});

test("AI explorer, section anchors, FAQ and narrow layouts remain usable", async ({ page }, testInfo) => {
  await page.goto("/doc");
  for (const flow of DOC_AI_FLOWS) {
    await page.getByRole("button", { name: flow.title, exact: true }).click();
    await expect(page.locator(".dg-ai-detail")).toContainText(flow.boundary);
    await expect(page.locator(".dg-ai-pipeline li")).toHaveCount(4);
  }
  const nav = page.getByRole("navigation", { name: "On this page", exact: true });
  await nav.getByRole("link", { name: "Common questions", exact: true }).click();
  await expect(page).toHaveURL(/#questions$/);
  const faq = page.locator("details").filter({ hasText: "Does AI grade an exam" });
  await faq.locator("summary").click();
  await expect(faq.locator("p")).toBeVisible();
  await expect(faq).toContainText("a person makes review and hiring decisions");
  await page.goto("/doc");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("documentation-top.png"), fullPage: false });
  await page.getByRole("navigation", { name: "On this page", exact: true }).getByRole("link", { name: "Interactive tours", exact: true }).click();
  await expect(nav.getByRole("link", { name: "Interactive tours", exact: true })).toHaveAttribute("aria-current", "location");
  await page.screenshot({ path: testInfo.outputPath("documentation-tour.png"), fullPage: false });
  await page.setViewportSize({ width: 320, height: 780 });
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test("supplied video is local, seekable, non-autoplaying and has a recovery path", async ({ page, request }) => {
  await page.goto("/doc");
  const video = page.getByLabel("TalentForge product walkthrough", { exact: true });
  await expect(video).toHaveAttribute("preload", "none");
  expect(await video.evaluate(element => element.autoplay)).toBe(false);
  const source = await video.locator("source").getAttribute("src");
  const response = await request.get(source, { headers: { Range: "bytes=0-1023" } });
  expect(response.status()).toBe(206);
  expect(response.headers()["content-type"]).toContain("video/mp4");
  expect(response.headers()["content-range"]).toMatch(/bytes 0-1023\/25025557/);
  await video.dispatchEvent("error");
  await expect(page.getByRole("alert")).toContainText("could not load this video");
  await expect(page.getByRole("link", { name: "Open the MP4 directly" })).toHaveAttribute("href", source);
  await page.getByRole("button", { name: "retry the player" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("sign-in simulation is distinct from sign-up and never asks for a real password", async ({ page }) => {
  await page.goto("/doc#explore");
  const tour = page.getByTestId("docs-tour");
  await tour.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(tour.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(tour.locator('input[type="password"]')).toHaveCount(0);
  await tour.getByRole("button", { name: "Simulate signing in", exact: true }).click();
  await expect(tour.getByRole("status")).toContainText("MOCK sign-in complete");
});

test("the actual supplied MP4 decodes and plays", async ({ page }) => {
  await page.goto("/doc#watch");
  const video = page.getByLabel("TalentForge product walkthrough", { exact: true });
  await page.getByRole("button", { name: "Play video", exact: true }).click();
  await expect.poll(() => video.evaluate(element => element.currentTime), { timeout: 30000 }).toBeGreaterThan(0);
  expect(await video.evaluate(element => Number.isFinite(element.duration) && element.duration > 0)).toBe(true);
  await video.evaluate(element => element.pause());
});

test("all tour previews fit narrow phones, tablets and laptops", async ({ page }) => {
  await page.goto("/doc#explore");
  const tour = page.getByTestId("docs-tour");
  for (const width of [320, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const role of ["candidate", "company"]) {
      await tour.getByRole("button", { name: role === "candidate" ? "For candidates" : "For companies", exact: true }).click();
      for (const step of DOC_TOURS[role]) {
        await tour.getByRole("navigation", { name: `${role} walkthrough steps` }).getByRole("button", { name: new RegExp(step.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).click();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px ${role}/${step.id}`).toBe(true);
      }
    }
  }
});

async function openScreen(tour, role, id) {
  const step = DOC_TOURS[role].find(item => item.id === id);
  await tour.getByRole("navigation", { name: `${role} walkthrough steps`, exact: true }).getByRole("button", { name: new RegExp(step.label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) }).click();
}

test("current-platform guide has no R0 framing and sample Google access never starts OAuth", async ({ page }) => {
  const requests = [];
  await page.route("**/api/**", route => { requests.push(route.request().url()); return route.abort(); });
  await page.goto("/doc#explore");
  await expect(page.locator(".dg-page")).not.toContainText(/\bR0\b|prototype/i);
  await page.getByRole("link", { name: /Company workspace 16 guided screens/ }).click();
  await expect(page.getByTestId("docs-tour").getByRole("button", { name: "For companies", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("link", { name: /Candidate workspace 15 guided screens/ }).click();
  expect(DOC_TOURS.candidate.length).toBe(15);
  expect(DOC_TOURS.company.length).toBe(16);
  const tour = page.getByTestId("docs-tour");
  await tour.getByRole("button", { name: "Preview Google sign-in", exact: true }).click();
  await expect(tour.locator(".dg-scene-notice")).toContainText("No Google popup or sign-in request was made");
  expect(await page.locator('script[src*="accounts.google.com"]').count()).toBe(0);
  expect(requests).toEqual([]);
});

test("candidate workspace supports editable profile, device checklist, answers and dual review", async ({ page }, testInfo) => {
  await page.goto("/doc#explore");
  const tour = page.getByTestId("docs-tour");
  await openScreen(tour, "candidate", "profile");
  await tour.getByLabel("Candidate display name · fictional only", { exact: true }).fill("Alex Example");
  await tour.getByRole("button", { name: "Analyse sample CV", exact: true }).click();
  await expect(tour.locator(".dgx-data-flow")).toContainText("Redact PII");
  await openScreen(tour, "candidate", "passport");
  await expect(tour.locator(".dg-passport h4")).toHaveText("Alex Example");
  await tour.getByRole("button", { name: "Preview public verification", exact: true }).click();
  await expect(tour.locator(".dgx-release")).toContainText("Verification: valid");
  await tour.getByRole("button", { name: "Revoke sample link", exact: true }).click();
  await expect(tour.locator(".dgx-release")).toContainText("Verification: revoked");
  await openScreen(tour, "candidate", "examsetup");
  const checks = tour.locator(".dgx-checklist input[type=checkbox]");
  for (let i = 0; i < await checks.count(); i++) await checks.nth(i).check();
  await expect(tour.locator(".dg-inline-heading")).toContainText("Ready · MOCK");
  await openScreen(tour, "candidate", "exam");
  await tour.getByLabel("Try a fictional answer · never sent for grading", { exact: true }).fill("Check nulls and duplicate records, then reconcile totals.");
  await tour.getByRole("button", { name: "Save preview answer", exact: true }).click();
  await expect(tour.locator(".dgx-save-note")).toContainText("Saved locally");
  await tour.getByRole("button", { name: "Flag question", exact: true }).click();
  await expect(tour.getByRole("button", { name: "Unflag question", exact: true })).toBeVisible();
  await tour.locator(".dgx-question-palette button").nth(1).click();
  await tour.locator(".dgx-question-palette button").nth(0).click();
  await expect(tour.getByRole("textbox", { name: "Try a fictional answer · never sent for grading", exact: true })).toHaveValue(/Check nulls/);
  await tour.locator(".dgx-app-window").screenshot({ path: testInfo.outputPath("candidate-assessment-workspace.png") });
  await openScreen(tour, "candidate", "review");
  await tour.getByRole("button", { name: "Preview academic review approval", exact: true }).click();
  await expect(tour.locator(".dgx-release")).toContainText("Verified result stays locked");
  await tour.getByRole("button", { name: "Preview integrity review approval", exact: true }).click();
  await expect(tour.locator(".dgx-release")).toContainText("Verified release · MOCK");
  await tour.getByRole("button", { name: "Reopen academic review", exact: true }).click();
  await expect(tour.locator(".dgx-release")).toContainText("Verified result stays locked");
});

test("company editor carries its fictional job into publication and all interview methods are selectable", async ({ page }, testInfo) => {
  await page.goto("/doc#explore");
  const tour = page.getByTestId("docs-tour");
  await tour.getByRole("button", { name: "For companies", exact: true }).click();
  await openScreen(tour, "company", "organisation");
  await tour.getByLabel("Organisation name", { exact: true }).fill("Example Data Studio");
  await openScreen(tour, "company", "job");
  await tour.getByLabel("Job title", { exact: true }).fill("Sample Analytics Engineer");
  await tour.getByRole("button", { name: "Data visualisation", exact: true }).click();
  await expect(tour.getByRole("button", { name: "Data visualisation", exact: true })).toHaveAttribute("aria-pressed", "true");
  await tour.getByRole("button", { name: "Save mock job draft", exact: true }).click();
  await tour.locator(".dgx-app-window").screenshot({ path: testInfo.outputPath("company-job-workspace.png") });
  await openScreen(tour, "company", "publish");
  await expect(tour.locator(".dgx-upload")).toContainText("Sample Analytics Engineer");
  await expect(tour.locator(".dgx-upload")).toContainText("Example Data Studio");
  await openScreen(tour, "company", "interview");
  await tour.getByRole("button", { name: "Add sample question", exact: true }).click();
  await expect(tour.getByLabel("Question 2", { exact: true })).toBeVisible();
  await tour.getByRole("button", { name: "Live room", exact: true }).click();
  await expect(tour.getByLabel("Invitation note", { exact: true })).toBeVisible();
  await tour.getByRole("button", { name: "Manual / Zoom", exact: true }).click();
  await expect(tour.getByLabel("Example meeting link", { exact: true })).toHaveValue("https://example.invalid/mock-meeting");
  await openScreen(tour, "company", "team");
  await tour.getByRole("combobox", { name: "Invitation role", exact: true }).selectOption("Viewer");
  await expect(tour.locator(".dgx-panel")).toContainText("no job publishing or stage changes");
  await tour.getByRole("button", { name: "Reset", exact: true }).click();
  await openScreen(tour, "company", "job");
  await expect(tour.getByLabel("Job title", { exact: true })).toHaveValue("Junior Data Analyst");
});

test("voice hand-over, live controls, learning and admin-scoped result permissions stay local", async ({ page }) => {
  const calls = [];
  await page.route("**/api/**", route => { calls.push(route.request().url()); return route.abort(); });
  await page.goto("/doc#explore");
  const tour = page.getByTestId("docs-tour");
  await openScreen(tour, "candidate", "learn");
  await tour.getByRole("button", { name: "Start this sample resource", exact: true }).click();
  await expect(tour.locator(".dgx-learning-card")).toContainText("In progress");
  await tour.getByRole("button", { name: "Mark sample completed", exact: true }).click();
  await expect(tour.locator(".dgx-learning-card")).toContainText("Completed");
  await openScreen(tour, "candidate", "interview");
  await tour.getByRole("button", { name: "Preview next interview state", exact: true }).click();
  await tour.getByRole("button", { name: "Preview next interview state", exact: true }).click();
  await expect(tour.locator(".dgx-voice-state-path .is-current")).toHaveText("Listening");
  await tour.getByRole("button", { name: "Bangla", exact: true }).click();
  await expect(tour.locator('.dg-chat-bubble p[lang="bn"]')).toBeVisible();
  await openScreen(tour, "candidate", "live");
  await tour.getByRole("button", { name: "Mute preview", exact: true }).click();
  await expect(tour.getByRole("button", { name: "Unmute preview", exact: true })).toBeVisible();
  await tour.getByRole("button", { name: "For companies", exact: true }).click();
  await openScreen(tour, "company", "results");
  const videoAccess = tour.getByRole("checkbox", { name: "Admin permits interview-video access", exact: true });
  await expect(videoAccess).toBeDisabled();
  await tour.getByRole("button", { name: "Simulate admin result release", exact: true }).click();
  await videoAccess.check();
  await expect(tour.locator(".dgx-permission-items")).toContainText("Video: permitted · MOCK");
  expect(calls).toEqual([]);
});
