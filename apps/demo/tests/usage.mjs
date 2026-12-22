// Serve the built files under the public hostname inside Playwright only.
// No requests, including setup clicks and analytics, reach the network.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(
  process.env.DEMO_DIST ?? fileURLToPath(new URL("../dist", import.meta.url)),
);
const origin = "https://demo.everyapp.com";
const browser = await chromium.launch();
try {
  for (const mode of [
    "enabled",
    "doNotTrack",
    "globalPrivacyControl",
    "blocked",
  ]) {
    const context = await browser.newContext({
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    const received = [],
      errors = [];
    await context.addInitScript((mode) => {
      if (mode === "globalPrivacyControl" || mode === "doNotTrack")
        Object.defineProperty(navigator, mode, {
          value: mode === "doNotTrack" ? "1" : true,
        });
    }, mode);
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin === origin && request.method() === "GET") {
        const file = resolve(
          root,
          "." + (url.pathname === "/" ? "/index.html" : url.pathname),
        );
        if (file.startsWith(root + sep)) return route.fulfill({ path: file });
      }
      if (
        url.href === "https://analytics.everyapp.team/collect" &&
        request.method() === "POST"
      ) {
        if (request.headers().referer || request.headers().cookie)
          errors.push("unexpected referrer or cookie");
        received.push(request.postDataJSON());
        if (mode === "blocked") return route.abort();
        return route.fulfill({
          status: 204,
          headers: { "access-control-allow-origin": origin },
        });
      }
      errors.push(url.href);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => errors.push(e.message));
    const click = (name, role = "button") =>
      page.getByRole(role, { name, exact: true }).click();
    await page.goto(origin + "/?utm_source=private-value#/?q=private-value", {
      referer: "https://everyapp.com/private-value",
    });
    await page.getByRole("link", { name: "Open OpenMail" }).waitFor();
    await page.goto(origin + "/?utm_source=private-value#/intro");
    await click("Next");
    await click("Back");
    await click("Skip intro");
    await click("Open OpenMail", "link");
    await page.getByPlaceholder("Search mail").first().fill("private-value");
    await page.getByPlaceholder("Search mail").first().fill("");
    await click("Open Which link for our free SEO tools roundup?");
    await click("Meeting notes");
    await click("Mara Vale in OpenCRM");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: /^Reset( demo)?$/ }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Reset demo" })
      .click();
    await page.goto(origin + "/?utm_source=private-value#/intro");
    for (let i = 0; i < 3; i++) await click("Next");
    // Prevent the external navigation while exercising the actual link.
    await page
      .getByRole("link", { name: "Set up EveryApp" })
      .evaluate((link) =>
        link.addEventListener("click", (e) => e.preventDefault()),
      );
    await click("Set up EveryApp", "link");
    await click("Open Gateway");
    await page.getByRole("link", { name: "Open OpenMail" }).waitFor();
    if (mode === "enabled" || mode === "blocked") {
      const [view, ...events] = received;
      assert.equal(view.kind, "pageview");
      assert.equal(view.referrerUrl, "https://everyapp.com/");
      assert.equal(view.hostname, "demo.everyapp.com");
      assert.equal(view.pathname, "/");
      assert.ok(view.visitId);
      assert.ok(
        events.every(
          (e) =>
            e.visitId === view.visitId &&
            e.kind === "custom_event" &&
            e.siteId === view.siteId,
        ),
      );
      assert.doesNotMatch(
        JSON.stringify(received),
        /private-value|mara|stackweekly|@|\.example|#\/|\?q=/i,
      );
      assert.deepEqual(
        events.map((e) => [e.eventName, e.eventData].filter(Boolean)),
        [
          ["intro_step", { step: 1 }],
          ["intro_step", { step: 2 }],
          ["intro_skipped"],
          ["app_opened", { app: "mail" }],
          ["demo_action", { action: "open_email" }],
          ["app_opened", { app: "scribe" }],
          ["second_app_opened"],
          ["app_opened", { app: "crm" }],
          ["demo_reset"],
          ["intro_step", { step: 3 }],
          ["intro_step", { step: 4 }],
          ["setup_interest", { source: "intro" }],
          ["intro_completed"],
        ],
      );
    } else assert.deepEqual(received, []);
    assert.deepEqual(errors, []);
    console.log("PASS", mode, received.length, "intercepted requests");
    await context.close();
  }
} finally {
  await browser.close();
}
