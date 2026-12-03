import { expect, test } from "@playwright/test";

// Two-step sign-in (MFA) and email verification are not part of the product:
// an email and password are enough, and no MFA or verification UI appears.
async function mockApi(page) {
  const calls = [];
  let signedIn = false;
  await page.route("**/api/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, "");
    let body = null;
    try { body = request.postDataJSON(); } catch { /* not JSON */ }
    calls.push({ path, body, method: request.method() });
    const ok = (json) => route.fulfill({ json });
    if (path === "/auth/login" || path === "/auth/register") {
      signedIn = true;
      return ok({ token: "signin-test-token", role: body?.role || "candidate" });
    }
    if (path === "/enterprise/me") return signedIn ? ok({ role: "candidate", user: { name: "Signin Candidate", email: "signin@example.test" } }) : route.fulfill({ status: 401, json: { detail: "unauthorized" } });
    if (path === "/state") return ok({ user: { name: "Signin Candidate", email: "signin@example.test" }, consented: true, has_cv: true, confirmed: ["python"], passports: [], attempts: [] });
    if (path === "/candidate/profile/status") return ok({ status: "confirmed" });
    return ok({ items: [] });
  });
  return calls;
}

test("sign-in needs only email and password: no two-step code, no email verification", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sb_lang", "en"));
  const calls = await mockApi(page);
  await page.goto("/#signin");
  const dialog = page.getByRole("dialog", { name: "Sign in to TalentForge" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-describedby", "lp-auth-sub");
  // The close button is inside the dialog and focus starts inside it (A11Y-06).
  await expect(dialog.getByRole("button", { name: "Close" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest(".lp-auth-shell")))).toBe(true);
  await expect(page.getByLabel(/Authenticator code/i)).toHaveCount(0);
  await expect(page.getByText(/two-step|verify your email|check your email/i)).toHaveCount(0);
  await dialog.getByLabel("Email", { exact: false }).first().fill("signin@example.test");
  await dialog.locator('input[type="password"]').fill("correct horse battery");
  await dialog.locator("button.sb-submit").click();
  await expect(page.getByRole("dialog", { name: "Sign in to TalentForge" })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("sb_token"))).toBe("signin-test-token");
  expect(calls.some((call) => call.path.startsWith("/auth/mfa"))).toBe(false);
  const login = calls.find((call) => call.path === "/auth/login");
  expect(Object.keys(login.body).sort()).toEqual(["email", "password"]);
});

test("the sign-up dialog links the password-mismatch error to the field and keeps Tab inside", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sb_lang", "en"));
  await mockApi(page);
  await page.goto("/#signup");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const passwords = dialog.locator('input[type="password"]');
  await passwords.nth(0).fill("first-password-1");
  await passwords.nth(1).fill("different-password");
  await expect(passwords.nth(1)).toHaveAttribute("aria-invalid", "true");
  await expect(passwords.nth(1)).toHaveAttribute("aria-describedby", "lp-confirm-error");
  await expect(page.locator("#lp-confirm-error")).toBeVisible();
  // Background content is inert while the dialog is open.
  expect(await page.evaluate(() => Boolean(document.querySelector(".lp-hero")?.closest("[inert]")))).toBe(true);
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".lp-auth-shell")))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await page.evaluate(() => document.querySelectorAll("[inert]").length)).toBe(0);
});
