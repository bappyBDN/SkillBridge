import { expect, test } from "@playwright/test";
import { DOC_AI_FLOWS, DOC_SCREENS } from "../../src/docsContent.js";
import { SIM_STEPS } from "../../src/DocumentationSimulation.jsx";

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

// The in-screen actions that complete each step of the story, in order.
const STORY = {
  account: async (sim) => sim.getByRole("button", { name: "Create account", exact: true }).click(),
  profile: async (sim) => {
    await sim.getByRole("button", { name: "Analyse sample CV", exact: true }).click();
    await sim.getByRole("button", { name: "Confirm profile", exact: true }).click();
  },
  checks: async (sim) => {
    await sim.getByRole("button", { name: "Run checks", exact: true }).click();
    await sim.getByRole("button", { name: "Start initial exam", exact: true }).click();
  },
  exam: async (sim) => {
    await sim.getByLabel("25%", { exact: true }).check();
    await sim.getByRole("button", { name: "Submit exam", exact: true }).click();
  },
  review: async (sim) => {
    const release = sim.getByRole("button", { name: "Release verified result", exact: true });
    await expect(release).toBeDisabled();
    await sim.getByRole("button", { name: "Approve marks", exact: true }).click();
    await expect(release).toBeDisabled();
    await sim.getByRole("button", { name: "Approve integrity", exact: true }).click();
    await release.click();
  },
  passport: async (sim) => sim.getByRole("button", { name: "Copy verification link", exact: true }).click(),
  job: async (sim) => {
    await sim.getByRole("button", { name: "Submit for publication", exact: true }).click();
    await sim.getByRole("button", { name: "Approve publication", exact: true }).click();
  },
  apply: async (sim) => {
    await sim.getByRole("checkbox", { name: /Share my released assessment results/ }).check();
    await sim.getByRole("button", { name: "Submit application", exact: true }).click();
  },
  applicants: async (sim) => sim.getByRole("button", { name: /^Shortlist / }).click(),
  invite: async (sim) => sim.getByRole("button", { name: "Send invitation", exact: true }).click(),
  interview: async (sim) => {
    for (let i = 0; i < 3; i++) await sim.getByRole("button", { name: "Answer", exact: true }).click();
    await sim.getByRole("button", { name: "Finish interview", exact: true }).click();
  },
  release: async (sim) => {
    await sim.getByRole("checkbox", { name: "Interview video", exact: true }).check();
    await sim.getByRole("button", { name: "Approve and release", exact: true }).click();
  },
  decision: async (sim) => {
    await sim.getByRole("button", { name: "Invite to human interview", exact: true }).click();
    await sim.getByRole("button", { name: "Record decision", exact: true }).click();
  },
};

const outlineStep = (sim, id) => sim.getByRole("navigation", { name: "Simulation steps" }).getByRole("button", { name: new RegExp(SIM_STEPS.find((s) => s.id === id).title) });

test("landing Product guide link opens a reloadable public /doc page and keeps auth routes", async ({ page }) => {
  await page.goto("/");
  // The header link collapses on phones; the in-page guide links stay.
  await page.getByRole("link", { name: "Product guide", exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/doc$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("How TalentForge turns a CV");
  await page.reload();
  await expect(page).toHaveTitle(/Product guide.*TalentForge/);
  const nav = page.getByRole("navigation", { name: "Guide navigation" });
  await expect(nav.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", "/#signin");
  await expect(nav.getByRole("link", { name: "Get started" })).toHaveAttribute("href", "/#signup");
  await nav.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Sign in to TalentForge" })).toBeVisible();
});

test("the whole story runs without APIs, credentials, device permissions or stored changes", async ({ page }) => {
  const apiCalls = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", (route) => { apiCalls.push(route.request().url()); return route.abort(); });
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
  const sim = page.getByTestId("docs-simulation");
  await expect(sim.getByText("MOCK", { exact: true })).toBeVisible();
  expect(Object.keys(STORY)).toEqual(SIM_STEPS.map((step) => step.id));
  for (let i = 0; i < SIM_STEPS.length; i++) {
    const step = SIM_STEPS[i];
    await expect(sim.getByRole("heading", { level: 3 })).toHaveText(step.title);
    await expect(sim.getByRole("progressbar")).toHaveAttribute("aria-valuenow", String(i + 1));
    await STORY[step.id](sim);
    await expect(sim.locator(".sim-screen .sim-note").last()).toBeVisible();
    expect(await noOverflow(page), `No overflow: ${step.id}`).toBe(true);
    if (i < SIM_STEPS.length - 1) await sim.getByRole("button", { name: "Next step", exact: true }).click();
  }
  await expect(sim.locator(".sim-trail li")).toHaveCount(SIM_STEPS.length);
  await expect(sim.locator(".sim-trail")).toContainText("Recruiter decision: Invite to human interview");
  await sim.getByRole("button", { name: "Restart story", exact: true }).click();
  await expect(sim.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
  await expect(sim.locator(".sim-trail")).toHaveCount(0);
  expect(apiCalls).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.evaluate(() => window.__docPermissionCalls)).toBe(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
});

test("the candidate's sharing choice carries forward to the employer view, and restart clears it", async ({ page }) => {
  await page.goto("/doc#explore");
  const sim = page.getByTestId("docs-simulation");
  await outlineStep(sim, "apply").click();
  const sharing = sim.getByRole("checkbox", { name: /Share my released assessment results/ });
  await expect(sharing).not.toBeChecked();
  await sim.getByRole("button", { name: "Submit application", exact: true }).click();
  await sim.getByRole("button", { name: "Next step", exact: true }).click();
  await expect(sim.locator(".sim-employer-view")).toContainText("Hidden");
  await sim.getByRole("button", { name: "Change the candidate's choice", exact: true }).click();
  await sharing.check();
  await sim.getByRole("button", { name: "Next step", exact: true }).click();
  await expect(sim.locator(".sim-employer-view")).toContainText("Shared with consent");
  await expect(sim.locator(".sim-employer-view")).toContainText("84");
  await sim.getByRole("button", { name: "Restart", exact: true }).click();
  await outlineStep(sim, "apply").click();
  await expect(sharing).not.toBeChecked();
});

test("jumping ahead fills earlier steps with their defaults so every screen stays consistent", async ({ page }) => {
  await page.goto("/doc#explore");
  const sim = page.getByTestId("docs-simulation");
  await outlineStep(sim, "decision").click();
  await expect(sim.getByRole("progressbar")).toHaveAttribute("aria-valuenow", String(SIM_STEPS.length));
  await expect(sim.locator(".sim-outline li.done")).toHaveCount(SIM_STEPS.length - 1);
  await expect(sim.locator(".sim-draft")).toContainText("Hidden by the candidate");
  await expect(sim.locator(".sim-draft")).toContainText("Not shared by the admin");
  await expect(sim.getByRole("button", { name: "Record decision", exact: true })).toBeDisabled();
  await outlineStep(sim, "review").click();
  await expect(sim.getByRole("button", { name: "Release verified result", exact: true })).toHaveCount(0);
  await expect(sim.locator(".sim-screen")).toContainText("Verified result released");
});

test("play, pause, manual selection and restart are predictable", async ({ page }) => {
  await page.clock.install();
  await page.goto("/doc#explore");
  const sim = page.getByTestId("docs-simulation");
  const play = sim.getByRole("button", { name: "Play the story", exact: true });
  await play.click();
  await page.clock.fastForward(2700);
  await expect(sim.locator(".sim-screen")).toContainText("Account created");
  await page.clock.fastForward(2700);
  await expect(sim.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
  await sim.getByRole("button", { name: "Pause", exact: true }).click();
  await page.clock.fastForward(12000);
  await expect(sim.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
  await play.click();
  await expect(sim.getByRole("button", { name: "Pause", exact: true })).toHaveAttribute("aria-pressed", "true");
  await outlineStep(sim, "review").click();
  await expect(play).toHaveAttribute("aria-pressed", "false");
  await sim.getByRole("button", { name: "Restart", exact: true }).click();
  await expect(sim.getByRole("button", { name: "Previous", exact: true })).toBeDisabled();
});

test("profile, passport verification and Bangla interview stay local and consistent", async ({ page }) => {
  const calls = [];
  await page.route("**/api/**", (route) => { calls.push(route.request().url()); return route.abort(); });
  await page.goto("/doc#explore");
  const sim = page.getByTestId("docs-simulation");
  await sim.getByLabel("Full name · fictional only", { exact: true }).fill("Alex Example");
  await sim.getByRole("button", { name: "Create account", exact: true }).click();
  await sim.getByRole("button", { name: "Next step", exact: true }).click();
  await sim.getByRole("button", { name: "Analyse sample CV", exact: true }).click();
  await expect(sim.locator(".sim-flow")).toContainText("Redact PII");
  await outlineStep(sim, "passport").click();
  await expect(sim.locator(".sim-passport strong")).toHaveText("Alex Example");
  await sim.getByRole("button", { name: "Copy verification link", exact: true }).click();
  await sim.getByRole("button", { name: "Preview public verification", exact: true }).click();
  await expect(sim.locator(".sim-verify")).toContainText("Verification: valid");
  await sim.getByRole("button", { name: "Revoke link", exact: true }).click();
  await expect(sim.locator(".sim-verify")).toContainText("Verification: revoked");
  await outlineStep(sim, "invite").click();
  await sim.getByRole("button", { name: "Live room", exact: true }).click();
  await expect(sim.getByRole("button", { name: "Send invitation", exact: true })).toHaveCount(0);
  await sim.getByRole("button", { name: "Switch back to Voice AI", exact: true }).click();
  await sim.getByRole("button", { name: "বাংলা", exact: true }).click();
  await sim.getByRole("button", { name: "Send invitation", exact: true }).click();
  await sim.getByRole("button", { name: "Next step", exact: true }).click();
  await expect(sim.locator('.sim-transcript p[lang="bn"]').first()).toContainText("Alex");
  expect(calls).toEqual([]);
});

test("sample sign-up never asks for a real password or starts Google OAuth, and has no R0 framing", async ({ page }) => {
  const requests = [];
  await page.route("**/api/**", (route) => { requests.push(route.request().url()); return route.abort(); });
  await page.goto("/doc#explore");
  await expect(page.locator(".dg-page")).not.toContainText(/\bR0\b|prototype/i);
  const sim = page.getByTestId("docs-simulation");
  await expect(sim.locator('input[type="password"]')).toHaveCount(0);
  await sim.getByRole("button", { name: "Preview Google sign-in", exact: true }).click();
  await expect(sim.locator(".sim-note")).toContainText("No Google popup or sign-in request was made");
  expect(await page.locator('script[src*="accounts.google.com"]').count()).toBe(0);
  expect(requests).toEqual([]);
});

test("AI flows, screen reference, section anchors, FAQ and narrow layouts remain usable", async ({ page }, testInfo) => {
  await page.goto("/doc");
  for (const flow of DOC_AI_FLOWS) {
    await page.getByRole("button", { name: flow.title }).click();
    await expect(page.locator(".dg-ai-detail")).toContainText(flow.boundary);
    await expect(page.locator(".dg-ai-pipeline li")).toHaveCount(4);
  }
  await expect(page.locator(".dg-screen-list details")).toHaveCount(DOC_SCREENS.candidate.length);
  await page.getByRole("button", { name: /Company workspace/ }).click();
  await expect(page.locator(".dg-screen-list details")).toHaveCount(DOC_SCREENS.company.length);
  const nav = page.getByRole("navigation", { name: "On this page", exact: true });
  await nav.getByRole("link", { name: "Common questions", exact: true }).click();
  await expect(page).toHaveURL(/#questions$/);
  const faq = page.locator(".dg-faq details").filter({ hasText: "Does AI grade an exam" });
  await faq.locator("summary").click();
  await expect(faq.locator("p")).toBeVisible();
  await expect(faq).toContainText("a person makes review and hiring decisions");
  await page.goto("/doc");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("documentation-top.png"), fullPage: false });
  await nav.getByRole("link", { name: "Live simulation", exact: true }).click();
  await expect(nav.getByRole("link", { name: "Live simulation", exact: true })).toHaveAttribute("aria-current", "location");
  await page.screenshot({ path: testInfo.outputPath("documentation-simulation.png"), fullPage: false });
  await page.setViewportSize({ width: 320, height: 780 });
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  expect(await noOverflow(page)).toBe(true);
});

test("every simulation step fits narrow phones, tablets and laptops", async ({ page }) => {
  await page.goto("/doc#explore");
  const sim = page.getByTestId("docs-simulation");
  for (const width of [320, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const step of SIM_STEPS) {
      await outlineStep(sim, step.id).click();
      await expect(sim.getByRole("heading", { level: 3 })).toHaveText(step.title);
      expect(await noOverflow(page), `${width}px ${step.id}`).toBe(true);
    }
    await sim.getByRole("button", { name: "Restart", exact: true }).click();
  }
});

test("supplied video is local, seekable, non-autoplaying and has a recovery path", async ({ page, request }) => {
  await page.goto("/doc");
  const video = page.getByLabel("TalentForge product walkthrough", { exact: true });
  await expect(video).toHaveAttribute("preload", "none");
  expect(await video.evaluate((element) => element.autoplay)).toBe(false);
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

test("the actual supplied MP4 decodes and plays", async ({ page }) => {
  await page.goto("/doc#watch");
  const video = page.getByLabel("TalentForge product walkthrough", { exact: true });
  await page.getByRole("button", { name: "Play video", exact: true }).click();
  await expect.poll(() => video.evaluate((element) => element.currentTime), { timeout: 30000 }).toBeGreaterThan(0);
  expect(await video.evaluate((element) => Number.isFinite(element.duration) && element.duration > 0)).toBe(true);
  await video.evaluate((element) => element.pause());
});
