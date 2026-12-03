import { expect, test } from "@playwright/test";

test("the sign-in screen links to a one-time password reset flow", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.route("**/api/auth/forgot-password", (route) => route.fulfill({
    json: {
      ok: true,
      message: "If an account uses that address, a reset link has been sent.",
      reset_token: "synthetic-reset-token",
    },
  }));
  await page.route("**/api/auth/reset-password", (route) => route.fulfill({
    json: { ok: true, message: "Password updated. Sign in with your new password." },
  }));

  await page.goto("/#signin");
  await page.getByRole("link", { name: "Forgot password?" }).click();

  await expect(page.getByRole("heading", { name: "Reset your password", exact: true })).toBeVisible();
  await page.getByLabel("Email address", { exact: true }).fill("sadia@example.test");
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("If an account uses that address, a reset link has been sent.")).toBeVisible();
  await page.getByRole("link", { name: "Open the reset link (development)" }).click();

  await page.getByLabel("New password", { exact: true }).fill("N3w-Str0ng-Passw0rd-2027");
  await page.getByLabel("Confirm new password", { exact: true }).fill("N3w-Str0ng-Passw0rd-2027");
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page.getByText("Your password has been updated. Sign in with your new password.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to sign in" })).toHaveAttribute("href", "#signin");
  expect(errors).toEqual([]);
});

test("reset form blocks mismatched passwords before calling the API", async ({ page }) => {
  const errors = [];
  let resetCalls = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/auth/reset-password", (route) => {
    resetCalls += 1;
    return route.fulfill({ json: { ok: true } });
  });

  await page.goto("/#/reset-password?token=synthetic-reset-token");
  await page.getByLabel("New password", { exact: true }).fill("N3w-Str0ng-Passw0rd-2027");
  await page.getByLabel("Confirm new password", { exact: true }).fill("Different-Passw0rd-2027");
  await expect(page.getByText("New passwords do not match.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Set new password" })).toBeDisabled();
  await page.getByRole("button", { name: "Set new password" }).click({ force: true });
  expect(resetCalls).toBe(0);
  expect(errors).toEqual([]);
});

// Two-step sign-in (MFA) and email verification are not part of the product
// (user decision): account settings show password and sessions only.
async function candidateSettings(page, user) {
  const errors = [];
  const calls = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("sb_token", "account-test-token");
    localStorage.setItem("sb_lang", "en");
    window.requestIdleCallback = () => 0;
    window.cancelIdleCallback = () => {};
  });
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api/, "");
    let body = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    calls.push({ path, method: request.method(), body });
    const ok = (json, status = 200) => route.fulfill({ json, status });
    if (path === "/enterprise/me") return ok({ role: "candidate", user });
    if (path === "/state") return ok({ user, consented: true, from_profile: true, has_cv: true, confirmed: [], passports: [], attempts: [] });
    if (path === "/candidate/profile/status") return ok({ status: "confirmed" });
    if (path === "/auth/change-password") return ok({ ok: true });
    if (path.startsWith("/auth/mfa")) return ok({ detail: "mfa_removed" }, 404);
    return ok({ items: [] });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByRole("heading", { name: "Account & privacy", exact: true })).toBeVisible();
  return { errors, calls };
}

test("account settings have no two-step sign-in or email-verification prompts", async ({ page }) => {
  const { errors, calls } = await candidateSettings(page, { name: "Sadia Rahman", email: "sadia@example.test", has_password: true });
  await expect(page.getByText(/two-step|two-factor|TOTP|authenticator|recovery code/i)).toHaveCount(0);
  await expect(page.getByText(/verify your email|email not verified|verification email/i)).toHaveCount(0);
  await page.getByLabel("Current password", { exact: true }).fill("Str0ng-Passw0rd-2026");
  await page.getByLabel("New password", { exact: true }).fill("N3w-Str0ng-Passw0rd-2027");
  await page.getByLabel("Confirm new password", { exact: true }).fill("N3w-Str0ng-Passw0rd-2027");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect(page.getByText("Password updated. Other signed-in devices were signed out.")).toBeVisible();
  expect(calls.some((call) => call.path.startsWith("/auth/mfa"))).toBe(false);
  expect(errors).toEqual([]);
});

test("Google-only accounts set a first password without a current password", async ({ page }) => {
  const { errors, calls } = await candidateSettings(page, { name: "Sadia Rahman", email: "sadia@example.test", has_password: false });
  await expect(page.getByText("Set a password", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Current password", { exact: true })).toHaveCount(0);
  await page.getByLabel("New password", { exact: true }).fill("N3w-Str0ng-Passw0rd-2027");
  await page.getByLabel("Confirm new password", { exact: true }).fill("Different-Passw0rd-2027");
  await expect(page.getByLabel("Confirm new password", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Confirm new password", { exact: true }).fill("N3w-Str0ng-Passw0rd-2027");
  await page.getByRole("button", { name: "Save password" }).click();
  await expect.poll(() => calls.find((call) => call.path === "/auth/change-password")?.body)
    .toEqual({ current_password: "", new_password: "N3w-Str0ng-Passw0rd-2027" });
  expect(calls.some((call) => call.path.startsWith("/auth/mfa"))).toBe(false);
  expect(errors).toEqual([]);
});
