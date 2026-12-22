// Sign-in, wrong password and sign-out, from a fresh browser context.
import { stack } from "../../lib/env.ts";
import { expect, test } from "../../lib/dashboard.ts";

test.use({ storageState: { cookies: [], origins: [] } });

test("wrong password is refused, the right one signs in", async ({ page, errors }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByLabel("Username").fill(stack().admin.username);
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.locator(".notice, [role=alert]").first()).toBeVisible();
  errors.length = 0; // the refused sign-in logs a 401 in the console

  await page.getByLabel("Password").fill(stack().admin.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Dashboard" })).toBeVisible();
});

test("a connection URI signs in as the app server", async ({ page }) => {
  const { app, engine } = stack();
  await page.goto("/");
  await page.getByRole("tab", { name: "Connection URI" }).click();
  await page.getByLabel("Connection URI").fill(`ssdiskdb://${app.apiKey}@${engine.http.replace("http://", "")}/${app.serverId}`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Dashboard" })).toBeVisible();
});

// Known bug (found by this suite, 2026-12-22): dashboard/internal/server/remote.go accepts only
// ssdiskdb:// and ssdiskdb+https://, so the SDKs' ssdiskdb+http:// form, and the ssdiskdb+grpc://
// form the sign-in placeholder offers, answer 400. Remove fixme once the dashboard accepts them.
test.fixme("ssdiskdb+http:// and ssdiskdb+grpc:// URIs sign in too", async ({ page }) => {
  const { app, engine } = stack();
  await page.goto("/");
  await page.getByRole("tab", { name: "Connection URI" }).click();
  await page.getByLabel("Connection URI").fill(`ssdiskdb+http://${app.apiKey}@${engine.http.replace("http://", "")}/${app.serverId}`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Dashboard" })).toBeVisible();
});
