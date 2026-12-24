// Self-signed HTTPS (step 13.7), on a dashboard of its own beside the shared one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import { stack } from "../../lib/env.ts";
import { startDashboard, type Dashboard } from "../../lib/stack.ts";
import { expect, test } from "../../lib/dashboard.ts";

test.use({
  storageState: { cookies: [], origins: [] },
  ignoreHTTPSErrors: true,
  // A name that is not this computer's, as on a phone or another PC in the network.
  launchOptions: { args: ["--host-resolver-rules=MAP dashboard.test 127.0.0.1"] },
});

const account = { username: "e2e-https", password: "e2e-https-password" }; // for a throw-away dashboard

function start(dataDir: string, configured = false): Promise<Dashboard> {
  const { engine, dashboard } = stack();
  return startDashboard({ binary: dashboard.binary, dataDir, engineAdmin: engine.admin, tokenFile: engine.tokenFile,
    args: ["--tls-self-signed"], configured });
}

/** The SHA-256 fingerprint of the certificate a server presents. */
function fingerprint(url: string): Promise<string> {
  const { hostname, port } = new URL(url);
  return new Promise((done, reject) => {
    const socket = connect({ host: hostname, port: Number(port), rejectUnauthorized: false }, () => {
      done(socket.getPeerCertificate().fingerprint256);
      socket.end();
    });
    socket.once("error", reject);
  });
}

test("--tls-self-signed: set up and sign in over HTTPS, and a restart keeps the certificate", async ({ page, context }) => {
  const dataDir = mkdtempSync(join(tmpdir(), "ssdb-e2e-https-"));
  let dashboard: Dashboard | undefined;
  try {
    dashboard = await start(dataDir);
    expect(dashboard.url).toMatch(/^https:/);
    const certificate = await fingerprint(dashboard.url);
    expect(dashboard.log, "the log names the certificate the browser gets").toContain(`sha256=${certificate}`);

    await page.goto(`${dashboard.url}/?token=${encodeURIComponent(dashboard.setupToken)}`);
    await expect(page.getByRole("heading", { name: "Create the admin account" })).toBeVisible();
    await expect(page.getByText("This page is not encrypted")).toHaveCount(0);
    await page.getByLabel("Username").fill(account.username);
    await page.getByLabel("Password", { exact: true }).fill(account.password);
    await page.getByLabel("Confirm password").fill(account.password);
    await page.getByRole("button", { name: "Create admin account" }).click();
    await expect(page.getByRole("navigation", { name: "Dashboard" })).toBeVisible();
    const session = (await context.cookies(dashboard.url)).find((cookie) => cookie.name === "session");
    expect(session, "the session cookie travels over HTTPS only").toMatchObject({ secure: true, httpOnly: true });

    await page.goto("about:blank"); // stop polling before the dashboard goes away
    await dashboard.stop();
    dashboard = await start(dataDir, true);
    expect(await fingerprint(dashboard.url)).toBe(certificate);
  } finally {
    await dashboard?.stop();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("without HTTPS, the sign-in page warns that the password can be read", async ({ page }) => {
  const url = new URL(stack().dashboard.url);
  await page.goto(url.href);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByText("This page is not encrypted")).toHaveCount(0);
  url.hostname = "dashboard.test";
  await page.goto(url.href);
  await expect(page.getByRole("alert").filter({ hasText: "This page is not encrypted" })).toBeVisible();
});
