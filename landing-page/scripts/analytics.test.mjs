// After a production build. All browser and Worker requests stay local.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { chromium } from "playwright";
import { testWorker } from "./test-worker.mjs";

test("OpenAnalytics receives milestones, without the contents of forms or prompts", async (t) => {
  let accept = false;
  const worker = testWorker(
    t,
    { LOOPS_API_KEY: "test" },
    () => new Response(null, { status: accept ? 200 : 503 }),
  );
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.context().route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === "analytics.everyapp.team")
      return route.fulfill({
        contentType: "application/javascript",
        body: "window.events = []; window.openAnalytics = {track: (...args) => events.push(args)}",
      });
    if (url.hostname !== "everyapp.com") return route.abort();
    const path = "dist/client" + url.pathname;
    if (existsSync(path + "/index.html"))
      return route.fulfill({ path: path + "/index.html" });
    if (existsSync(path)) return route.fulfill({ path });
    const response = await worker.dispatchFetch(url.href, {
      method: request.method(),
      headers: request.headers(),
      body: request.postDataBuffer(),
    });
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async () => {
      if (window.denyCopy) throw Error("blocked");
    };
  });
  const visit = (path) =>
    page.goto("https://everyapp.com" + path, { waitUntil: "networkidle" });
  const events = () => page.evaluate(() => window.events.splice(0));
  const click = (name) => page.getByText(name, { exact: true }).first().click();
  const copied = (type, source, app) => [
    "prompt_or_command_copied",
    { type, source, ...(app && { app }) },
  ];

  await visit("/");
  await click("Set up EveryApp…");
  await page.evaluate(() => (window.denyCopy = true));
  await click("Copy setup prompt");
  await page.getByText(/Text selected/).waitFor();
  assert.deepEqual(await events(), [["setup_opened", { source: "hero" }]]);
  await page.evaluate(() => (window.denyCopy = false));
  await click("Copy setup prompt");
  await page.keyboard.press("Escape");
  await click("See the mission control prompt…");
  await page.getByLabel("Your prompt").fill("private prompt");
  await click("Copy prompt");
  await page.keyboard.press("Escape");
  assert.deepEqual(await events(), [
    copied("setup", "hero"),
    ["build_opened", { source: "mission_control" }],
    copied("build", "mission_control"),
  ]);

  await page.getByLabel("Email address").fill("test@example.invalid");
  await click("Keep me posted");
  await page.getByText(/couldn’t save/).waitFor();
  assert.deepEqual(await events(), []);
  accept = true;
  await click("Keep me posted");
  await page.getByText(/Thanks/).waitFor();
  await page.evaluate(() =>
    document.addEventListener("click", (e) => e.preventDefault()),
  );
  await click("Try the demo");
  await page.locator("a.head-github").click();
  assert.deepEqual(await events(), [
    ["updates_subscribed", {}],
    ["demo_clicked", {}],
    ["github_clicked", { app: "every-app/every-app" }],
  ]);

  await visit("/docs/quickstart");
  await click("Copy the agent prompt");
  for (const button of await page.locator("figure button").all())
    await button.click();
  assert.deepEqual(await events(), [
    ["setup_opened", { source: "quickstart" }],
    copied("setup", "quickstart"),
    copied("cli", "docs"),
    copied("gateway", "docs"),
    copied("install", "docs", "starter_apps"),
    copied("setup", "docs"),
  ]);

  const app = "every-app/open-seo";
  await visit("/docs/apps/openseo");
  await page.locator("figure button").first().click();
  assert.deepEqual(await events(), [copied("install", "docs", app)]);
  await visit("/explore/apps/" + app);
  await click("Install from your terminal");
  await click("Copy command");
  await click("See an example…");
  await page.locator("dialog").getByText("Set up your Gateway").click();
  await click("Copy setup prompt");
  assert.deepEqual(await events(), [
    ["terminal_install_opened", { app }],
    copied("install", "listing", app),
    ["app_previewed", { app }],
    ["setup_opened", { source: "preview", app }],
    copied("setup", "preview", app),
  ]);

  await page.keyboard.press("Escape");
  await click("Install in my workspace");
  await page
    .getByPlaceholder("apps.yourcompany.com")
    .fill("private.invalid/path");
  await click("Review in workspace");
  await page.getByRole("alert").waitFor();
  assert.deepEqual(await events(), [["workspace_install_opened", { app }]]);
  await page.evaluate(() => {
    window.openAnalytics.track = () => {
      throw Error("blocked");
    };
  });
  await page.locator(".market-install .gateway-link").click();
  await click("Copy setup prompt");
  await page.getByText(/Paste it into your AI coding assistant/).waitFor();

  await visit("/docs/create-an-app");
  for (const button of await page.locator("figure button").all())
    await button.click();
  assert.deepEqual(await events(), [
    copied("build", "docs"),
    copied("build", "docs"),
  ]);
  await visit("/explore/submit");
  assert.equal(await page.evaluate(() => !!window.openAnalytics), false);
});
