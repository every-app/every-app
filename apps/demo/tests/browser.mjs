// Exercise the compiled, static preview. The only allowed traffic is GETs
// for the page and its own bundled scripts, CSS, images and fonts.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { appSettingsJourney } from "./app-settings.mjs";
import { settingsJourney } from "./settings.mjs";

const base = new URL(process.env.DEMO_PREVIEW ?? "http://127.0.0.1:4821");
assert.ok(
  ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
    (base.protocol === "https:" && base.hostname.endsWith(".ts.net")),
  "Use a local or private demo preview",
);
const origin = base.origin;
const welcomeTitle = "How we use EveryApp for OpenSEO";
const proof = process.env.DEMO_PROOF;
const promptText = await readFile(
  new URL(
    "../../../landing-page/content/docs/setup-prompt.txt",
    import.meta.url,
  ),
  "utf8",
);
const runs = [
  {
    browser: chromium,
    theme: "light",
    width: 1440,
    height: 900,
    name: "desktop",
  },
  { browser: chromium, theme: "dark", width: 390, height: 844, name: "phone" },
  { browser: webkit, theme: "light", width: 390, height: 844, name: "webkit" },
];
function denyServices() {
  function forbidden(name) {
    return () => {
      console.error("Unexpected service call: " + name);
      throw new Error(name + " is unavailable in the demo");
    };
  }
  window.fetch = forbidden("fetch");
  XMLHttpRequest.prototype.send = forbidden("XMLHttpRequest");
  navigator.sendBeacon = forbidden("beacon");
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = forbidden("getUserMedia");
    navigator.mediaDevices.getDisplayMedia = forbidden("getDisplayMedia");
  }
  if (navigator.clipboard) {
    navigator.clipboard.writeText = forbidden("clipboard");
    navigator.clipboard.readText = forbidden("clipboard");
  }
  if (navigator.serviceWorker)
    navigator.serviceWorker.register = forbidden("service worker");
  document.addEventListener("securitypolicyviolation", (e) =>
    console.error("CSP violation " + e.violatedDirective),
  );
}

async function journey({ browser: engine, theme, width, height, name }) {
  const browser = await engine.launch({
    executablePath:
      engine === webkit ? process.env.DEMO_WEBKIT_PATH : undefined,
  });
  const phone = width < 768;
  const problems = [];
  const requests = [];
  const context = await browser.newContext({
    colorScheme: theme,
    viewport: { width, height },
    isMobile: phone,
    hasTouch: phone,
    serviceWorkers: "block",
    reducedMotion: process.env.DEMO_MOTION === "1" ? "no-preference" : "reduce",
    timezoneId: "America/Los_Angeles",
  });
  await context.addInitScript(denyServices);
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const filename = url.pathname;
    const asset =
      filename === "/" ||
      filename === "/favicon.svg" ||
      filename.startsWith("/assets/") ||
      filename.startsWith("/fonts/") ||
      filename.startsWith("/apps/") ||
      filename === "/android-chrome-192x192.png";
    if (
      request.method() !== "GET" ||
      url.origin !== origin ||
      !asset ||
      url.search ||
      !["document", "stylesheet", "script", "image", "font"].includes(
        request.resourceType(),
      )
    ) {
      problems.push(
        "Blocked unexpected " +
          request.resourceType() +
          " request to " +
          url.origin +
          filename,
      );
      return route.abort();
    }
    requests.push(filename);
    return route.continue();
  });
  context.on("console", (e) => {
    if (e.type() === "error") problems.push(e.text().slice(0, 200));
  });
  context.on("page", (tab) => {
    tab.on("pageerror", (e) => problems.push(e.message));
    tab.on("websocket", () => problems.push("Unexpected web socket"));
    tab.on("popup", () => problems.push("Unexpected new window"));
  });
  context.on("response", (response) => {
    if (!response.ok()) problems.push(response.status() + " " + response.url());
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const by = (role, name, root = page) =>
    root.getByRole(role, { name, exact: typeof name === "string" });
  const button = (name, root = page) => by("button", name, root);
  const dialog = page.locator('[role="dialog"],[role="alertdialog"]').last();
  const click = async (locator) => (phone ? locator.tap() : locator.click());
  const press = (name, root) => click(button(name, root));
  const field = (name, root = page) => root.getByLabel(name, { exact: true });
  const visible = (locator) => locator.first().waitFor({ state: "visible" });
  const see = (text) => visible(page.getByText(text, { exact: true }));
  const step = (label) => {
    assert.deepEqual(problems, []);
    console.log("PASS", name, label);
  };
  const goto = async (fragment) => {
    await page.evaluate((fragment) => {
      location.hash = "#/" + fragment;
    }, fragment);
    await page.waitForURL((u) => u.hash === "#/" + fragment);
  };
  const read = () =>
    page.evaluate(() =>
      JSON.parse(localStorage.getItem("everyapp-demo:openseo:v1")),
    );
  const at = (fragment) =>
    page.waitForURL((url) => url.hash.startsWith("#/" + fragment));
  const goApp = async (name) => {
    await press("Switch apps");
    await click(by("menuitem", name));
    await page.getByRole("menu").waitFor({ state: "hidden" });
  };
  const nav = async (label) => {
    if (phone) await press("Toggle sidebar");
    await click(
      by(
        "link",
        label,
        page.getByRole("navigation", { name: "Main navigation" }),
      ),
    );
    if (phone)
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .waitFor({ state: "hidden" });
  };
  async function dismiss() {
    if (phone)
      await click(dialog.getByRole("button", { name: /^Close/ }).first());
    else await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  }
  async function shot(label) {
    if (!proof) return;
    await mkdir(proof, { recursive: true });
    await page.screenshot({
      path: path.join(proof, name + "-" + label + ".png"),
      animations: "disabled",
    });
  }
  async function reset() {
    await press(/^Reset( demo)?$/);
    await press("Reset demo", dialog);
    await see(welcomeTitle);
  }
  try {
    const response = await page.goto(origin);
    assert.match(response.headers()["permissions-policy"], /microphone=\(\)/);
    assert.match(
      await page
        .locator('meta[http-equiv="Content-Security-Policy"]')
        .getAttribute("content"),
      /connect-src https:\/\/analytics\.everyapp\.team\/collect;/,
    );
    await see(welcomeTitle);
    await visible(by("dialog", welcomeTitle));
    await see("Step 1 of 4");
    const welcomeCopy = await dialog.innerText();
    assert.doesNotMatch(welcomeCopy, /After this short introduction/);
    const appNames = [
      "OpenAnalytics",
      "OpenSEO",
      "OpenMail",
      "OpenCRM",
      "OpenScribe",
    ];
    assert.deepEqual(
      await dialog.locator("li strong").allInnerTexts(),
      appNames,
    );
    assert.equal(await dialog.locator("a").count(), 0);
    assert.equal(await by("link", "Open OpenCRM").count(), 0);
    await visible(page.locator(".demo-tile"));
    await page.keyboard.press("Enter");
    await page.mouse.click(3, 3);
    await visible(button("Next"));
    await page.keyboard.press("Tab");
    // WebKit can briefly focus the dialog guard before it moves to a button.
    await visible(dialog.locator("button:focus"));
    await page.keyboard.press("Shift+Tab");
    await shot("welcome");
    const helpers = {
      page,
      phone,
      press,
      click,
      by,
      button,
      field,
      dialog,
      visible,
      see,
      step,
      read,
      goto,
      shot,
      reset,
    };
    const next = () => press("Next");
    // Compare the settled dialog across steps, excluding its entrance animation.
    const introFrame = async () => {
      const frame = await dialog.evaluate(async (root) => {
        await document.fonts.ready;
        await Promise.all(root.getAnimations().map((a) => a.finished));
        const box = (selector) =>
          root.querySelector(selector).getBoundingClientRect();
        const { x, y, width, height } = box(".intro-actions .o-btn-primary");
        const rows = Array.from(
          root.querySelectorAll(".intro-row"),
          (row) => row.getBoundingClientRect().height,
        );
        return {
          anchors: [
            box("header").top,
            box(".o-dialog-title").top,
            x,
            y,
            width,
            height,
          ],
          rows,
        };
      });
      if (frame.rows.length)
        assert.ok(Math.max(...frame.rows) - Math.min(...frame.rows) <= 1);
      return frame.anchors;
    };
    await see(welcomeTitle);
    const anchors = await introFrame();
    await next();
    await see("Build tools with your agent");
    assert.deepEqual(await introFrame(), anchors);
    const [left, right] = await dialog
      .locator(".intro-options li")
      .evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().toJSON()),
      );
    assert.equal(left.top, right.top);
    assert.ok(left.right <= right.left);
    assert.deepEqual(await dialog.locator("li strong").allInnerTexts(), [
      "Customize",
      "Build from scratch",
    ]);
    const progress = by("navigation", "Onboarding steps", dialog);
    assert.deepEqual(await progress.getByRole("button").allTextContents(), [
      "Apps",
      "Build",
      "Hosting",
      "Agents",
    ]);
    assert.equal(
      await button("Build", progress).getAttribute("aria-current"),
      "step",
    );
    assert.equal(await progress.locator("[data-done]").count(), 1);
    assert.equal(await dialog.locator("table, a, [role=radio]").count(), 0);
    assert.equal(await dialog.getByText("Preview an example").count(), 0);
    await press("Back");
    await see(welcomeTitle);
    await next();
    await next();
    await see("Runs in your own Cloudflare account");
    assert.deepEqual(await introFrame(), anchors);
    await next();
    await see("Give your agent access to EveryApp");
    assert.deepEqual(await introFrame(), anchors);
    await see("Step 4 of 4");
    assert.deepEqual(await dialog.locator("li strong").allInnerTexts(), [
      "Add tools",
      "Set permissions",
      "Switch agents",
    ]);
    async function checkQuickStart(link) {
      await visible(link);
      assert.equal(
        await link.getAttribute("href"),
        "https://everyapp.com/docs/quickstart",
      );
      assert.equal(await link.getAttribute("target"), "_blank");
      assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
    }
    await checkQuickStart(by("link", "Set up EveryApp", dialog));
    await press("Open Gateway");
    await visible(by("link", "Open OpenCRM"));
    await visible(by("heading", "All apps"));
    await checkQuickStart(by("link", "Quick start guide"));
    assert.equal(await button("View prompt").count(), 0);
    // Stub only this button's explicit copy. Do not touch the host clipboard.
    await page.evaluate(() => {
      window.copies = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.copies.push(text);
          },
        },
      });
    });
    await press("Copy prompt");
    await visible(button("Copied"));
    await see("Paste into your agent");
    assert.deepEqual(await page.evaluate(() => window.copies), [promptText]);
    await page.reload();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => {
            throw new DOMException("Denied", "NotAllowedError");
          },
        },
      });
    });
    await press("Copy prompt");
    await visible(dialog.getByText(/blocked copying/));
    assert.equal(await dialog.locator("textarea").count(), 0);
    await press("Select all", dialog);
    await visible(dialog.getByText(/Prompt selected/));
    assert.equal(
      await page.evaluate(() =>
        window.getSelection()?.getRangeAt(0).toString(),
      ),
      promptText,
    );
    await press("Done", dialog);
    await press("About this demo");
    await click(dialog.getByText("Software licenses"));
    await visible(dialog.getByText(/Copyright .c. 2026 Cloudflare/));
    await page.keyboard.press("Escape");
    const first = await read();
    await page.evaluate(() => {
      const key = "everyapp-demo:openseo:v1";
      const stored = JSON.parse(localStorage.getItem(key));
      delete stored.builderIntroSeen;
      stored.tourComplete = true;
      stored.welcomed = true;
      stored.contacts[0].name = "June Park";
      localStorage.setItem(key, JSON.stringify(stored));
    });
    await page.reload();
    await see(welcomeTitle);
    assert.equal((await read()).session, first.session);
    assert.equal((await read()).contacts[0].name, "June Park");
    await page.keyboard.press("Escape");
    await visible(button("Copy prompt"));
    await press("About this demo");
    await press("Replay intro");
    await at("intro");
    await press("Agents", progress);
    await see("Step 4 of 4");
    assert.equal(await progress.locator("[data-done]").count(), 3);
    await press("Build", progress);
    await see("Step 2 of 4");
    await press("Apps", progress);
    await see("Step 1 of 4");
    assert.equal(await progress.locator("[data-done]").count(), 0);
    await page.keyboard.press("Escape");
    await visible(button("Copy prompt"));
    await reset();
    step(
      "four steps, progress navigation, back, finish, exact setup prompt, copy and denial, notices, prior workspace and Escape",
    );
    if (process.env.DEMO_APPS_ONLY !== "1") await settingsJourney(helpers);
    await appSettingsJourney(helpers);
    if (
      process.env.DEMO_SETTINGS_ONLY === "1" ||
      process.env.DEMO_APPS_ONLY === "1"
    ) {
      assert.equal(context.pages().length, 1);
      assert.deepEqual(problems, []);
      return;
    }
    const original = await read();
    assert.equal(original.builderIntroSeen, false);
    await see("Step 1 of 4");
    await press("Skip intro");
    await visible(by("link", "Open OpenCRM"));
    assert.deepEqual(await page.locator(".demo-tile h3").allInnerTexts(), [
      ...appNames,
      "Build your own",
    ]);
    await page.reload();
    await visible(by("link", "Open OpenCRM"));
    assert.equal(await button("Skip intro").count(), 0);
    await field("Search your apps").fill("scribe");
    assert.equal(await page.locator(".demo-tile").count(), 1);
    await press("Clear search");
    await press("About this demo");
    const other = theme === "light" ? "Dark" : "Light";
    await click(dialog.getByText(other, { exact: true }));
    await page.waitForSelector(
      other === "Dark"
        ? '[data-theme="everyapp-dark"]'
        : '[data-theme="everyapp"]',
    );
    await click(
      dialog.getByText(theme === "light" ? "Light" : "Dark", { exact: true }),
    );
    await press("Replay intro");
    await at("intro");
    await press("Skip intro");
    await click(by("link", "Open OpenMail"));
    await press("Open Which link for our free SEO tools roundup?");
    await see("Which link for our free SEO tools roundup?");
    assert.equal(
      (await read()).threads.find((t) => t.id === "mara").unread,
      false,
    );
    step("first visit, skip, reload, search, theme, replay and story");
    await press("Meeting notes");
    await visible(by("tab", "Notes"));
    await click(by("tab", "Transcript"));
    await visible(page.getByText(/What are readers trying to do/));
    await press("Share");
    await press("Create link");
    await press("Copy link");
    assert.match(await by("textbox", "Public link").inputValue(), /^Demo only/);
    await page.keyboard.press("Escape");
    await press("Mara Vale in OpenCRM");
    await visible(dialog);
    await field("Note", dialog).fill("Follow up after publication.");
    await press("Add note", dialog);
    await see("Follow up after publication.");
    await press("Follow-up", dialog);
    await dialog.locator('[name="title"]').fill("Check the live article");
    await press("Add follow-up", dialog);
    await see("Check the live article");
    await click(by("checkbox", "Check the live article"));
    assert.ok(
      (await read()).tasks.find((t) => t.title === "Check the live article")
        .done,
    );
    await dismiss();
    await field("Search contacts").fill("Mara Vale");
    await see("Mara Vale");
    await press("Clear search");
    await press("New contact");
    await dialog.locator('input[name="name"]').fill("Juno Flint");
    await dialog.locator('input[name="email"]').fill("juno@moonbird.example");
    await dialog.locator('input[name="company"]').fill("Moonbird Media");
    await dialog
      .locator('select[name="list"]')
      .selectOption("Backlink outreach");
    await press("Create contact", dialog);
    await visible(dialog.getByText("Juno Flint", { exact: true }));
    await press("New deal", dialog);
    await dialog.locator('input[name="name"]').fill("Founder newsletter");
    await dialog.locator('input[name="amount"]').fill("1250");
    await press("Create deal", dialog);
    await see("Founder newsletter");
    await field("Stage for Founder newsletter", dialog).selectOption(
      "In review",
    );
    await page.reload();
    await visible(dialog);
    assert.equal(
      (await read()).deals.find((t) => t.name === "Founder newsletter").stage,
      "In review",
    );
    await dismiss();
    await nav("Companies");
    await see("Moonbird Media");
    await nav("Contacts");
    await field("Search contacts").fill("Moonbird");
    await see("Juno Flint");
    step(
      "linked email, transcript, CRM note, follow-up, new contact, deal and persisted stage",
    );

    await nav("Deals");
    await press("Customize with AI");
    await press("Apply change", dialog);
    const firstTask = page.locator(".crm-next").first();
    assert.match(await firstTask.innerText(), /Confirm Leo’s review date/);
    await nav(/^Follow-ups/);
    await click(by("checkbox", "Confirm Leo’s review date"));
    await nav("Deals");
    assert.match(await firstTask.innerText(), /Send Owen the workshop outline/);
    await click(firstTask);
    await visible(dialog.getByText("Edit follow-up", { exact: true }));
    await press("Cancel", dialog);
    await press("Customize view");
    await press("Restore original view", dialog);
    assert.equal(await page.locator(".crm-next").count(), 0);
    step("custom CRM view, overdue order, task completion and restore");

    await goApp("OpenMail");
    await press("Open Which link for our free SEO tools roundup?");
    // Searching from a thread switches to results after the first key.
    // The rest of the query must reach the same focused input.
    await field("Search mail").pressSequentially("from:mara is:starred", {
      delay: 25,
    });
    assert.equal(
      await field("Search mail").inputValue(),
      "from:mara is:starred",
    );
    await press("Open Which link for our free SEO tools roundup?");
    await press("Archive");
    const undo = button(
      "Undo",
      page.locator("[data-sonner-toast]").filter({ hasText: "Archived" }),
    );
    // This toast lives outside the main page. Sonner has its own focus rules.
    await page.keyboard.press("Tab");
    await undo.focus();
    assert.equal(
      await undo.evaluate((el) => getComputedStyle(el).outlineStyle),
      "solid",
    );
    await click(undo);
    await press("Open Which link for our free SEO tools roundup?");
    await press("Draft with AI");
    const draft = field("Message", dialog);
    assert.match(await draft.inputValue(), /Hi Mara/);
    await draft.fill("Here is the backlink checker for your article.");
    await press("Save draft", dialog);
    await press("Continue draft");
    assert.equal(
      await draft.inputValue(),
      "Here is the backlink checker for your article.",
    );
    await press("Send", dialog);
    await at("mail/sent/mara");
    await see("Here is the backlink checker for your article.");
    await press("Compose");
    await field("To", dialog).fill("juno@moonbird.example");
    await field("Subject", dialog).fill("Editorial notes");
    await press("Draft with AI", dialog);
    assert.match(await draft.inputValue(), /Juno/);
    await press("Save draft", dialog);
    await nav(/^Drafts/);
    await visible(page.getByText("Editorial notes", { exact: false }));
    assert.ok(
      (await read()).drafts.some((d) => d.subject === "Editorial notes"),
    );
    step(
      "mail search, archive, undo, reply, saved edits, simulated send and compose",
    );

    await goApp("OpenScribe");
    await see("Coming up");
    await click(button("Take notes").first());
    await visible(button("Stop"));
    const live = (await read()).meetings[0];
    assert.equal(live.eventId, "review");
    assert.equal(
      await page.evaluate((start) => new Date(start).getHours(), live.startsAt),
      10,
    );
    assert.ok(live.timerStartedAt);
    await field("Your notes").fill("Share the report with Juno.");
    await shot("simulated-call");
    await goApp("OpenCRM");
    await press(/Simulated recording/);
    await press("Stop");
    await visible(by("tab", "Notes"));
    await visible(
      page.getByText("Share the report with Juno.", { exact: false }),
    );
    await click(by("tab", "Transcript"));
    await visible(page.getByText(/visitors this week\?/));
    await click(by("tab", "Notes"));
    await press("Edit");
    await field("Edit notes").fill(
      "## Follow-up\nSend the report to Moonbird.",
    );
    await press("Save");
    await page.reload();
    await visible(
      page.getByText("Send the report to Moonbird.", { exact: false }),
    );
    const recorded = (await read()).meetings[0];
    assert.equal(recorded.status, "done");
    assert.equal(recorded.startsAt, live.startsAt);
    assert.ok(Date.parse(recorded.endsAt) > Date.parse(recorded.startsAt));
    assert.ok(
      Date.parse(recorded.endsAt) - Date.parse(recorded.startsAt) < 60000,
    );
    step(
      "Scribe sample recording, live jottings, app switch, summary, transcript and editing",
    );

    await goto("scribe/search");
    await field("Search meetings").fill("report to Moonbird");
    await visible(page.getByText(/report to Moonbird/));
    await goto("connections");
    await press("Actions for Google Calendar");
    await click(by("menuitem", "Disconnect"));
    await press("Disconnect", dialog);
    await goto("scribe/home");
    await visible(page.getByText(/Google Calendar/));
    assert.equal(await button("Take notes").count(), 0);
    await goto("scribe/settings");
    await press("Reconnect");
    assert.equal(
      (await read()).workspace.accounts.find((a) => a.id === "calendar").linked,
      true,
    );
    await goto("scribe/home");
    await visible(button("Take notes"));
    await nav("Templates");
    await visible(button("Outreach call"));
    if (phone)
      assert.ok((await button("Outreach call").boundingBox()).height >= 44);
    await press("Outreach call");
    await at("scribe/templates/sales");
    step(
      "search, simulated sharing without clipboard access and local calendar switch",
    );

    await goApp("OpenAnalytics");
    await field("Date range").selectOption("7");
    await press(/^Pageviews/);
    await press("Compare");
    await press("Filter");
    await field("Filter by", dialog).selectOption("page");
    await field("Filter value", dialog).selectOption("/backlink-checker");
    await press("Apply filter", dialog);
    await see("Scroll depth");
    await press("Save report");
    await dialog
      .locator('input[name="name"]')
      .fill("Checker traffic last week");
    await press("Save report", dialog);
    await nav("Reports");
    await click(page.getByText("Checker traffic last week", { exact: true }));
    await visible(button("Remove Page filter"));
    assert.equal(await field("Date range").inputValue(), "7");
    assert.equal(await button("Compare").getAttribute("aria-pressed"), "false");
    assert.equal(
      await button(/^Pageviews/).getAttribute("aria-pressed"),
      "true",
    );
    await press(/See searches for/);
    await visible(by("heading", "GSC Insights"));
    assert.equal(await field("Landing page").inputValue(), "/backlink-checker");
    await press("View traffic");
    await visible(button("Remove Source filter"));
    await nav("Funnels");
    await field("Funnel").selectOption("Subscriptions");
    await see("Subscribers");
    step(
      "traffic metric, date range, filters, saved report, GSC handoff, return and funnel",
    );

    await nav("Real-time");
    await press("Pause");
    await press("Resume");
    await nav(/^Inbox/);
    await press("Mark all as read");
    assert.equal((await read()).seenAlerts.length, 3);
    await nav("Site settings");
    await press("Rename");
    await dialog.locator('input[name="name"]').fill("OpenSEO Demo");
    await press("Save", dialog);
    await goApp("OpenSEO");
    if (!phone) await see("OpenSEO Demo");
    await nav("Keyword Research");
    await by("searchbox", "Keywords").fill("technical seo checklist");
    await press("Search");
    await see("technical seo checklist");
    await press("Save");
    await press("Track");
    await nav("Rank Tracking");
    await field("Filter keywords").fill("technical seo checklist");
    await click(
      page.getByText("technical seo checklist", { exact: true }).first(),
    );
    await visible(dialog);
    await press("Create brief", dialog);
    await field("Title", dialog).fill("A technical SEO guide");
    await press("Save brief", dialog);
    await see("A technical SEO guide");
    await nav("Opportunities");
    await click(button("Create brief").first());
    await press("Cancel", dialog);
    await nav("Site Audit");
    await click(button("Mark resolved").first());
    assert.equal((await read()).auditDone.length, 1);
    step(
      "keyword research, save, track, content brief, opportunities and site audit",
    );

    await goApp("All apps");
    await click(by("link", "Build your own"));
    await field("App name").fill("Publisher tracker");
    await field("Follow up after").selectOption("5");
    await press("Build app");
    await press("Add to workspace");
    await visible(by("heading", "Publisher tracker"));
    const row = page.locator(".demo-pitch").filter({ hasText: "Stack Weekly" });
    await press("Prepare pitch", row);
    await see("Stack Weekly pitch ready.");
    await press("View pitches");
    await visible(button("Review draft", row));
    assert.equal(await button("View pitches").count(), 0);
    const workspace = await read();
    const pitch = workspace.custom.pitches.find(
      (t) => t.dealId === "deal-mara",
    );
    const due = new Date(pitch.prepared + "T12:00:00Z");
    due.setUTCDate(due.getUTCDate() + 5);
    assert.equal(
      workspace.tasks.find((t) => t.id === pitch.taskId).due,
      due.toISOString().slice(0, 10),
    );
    assert.ok(
      workspace.contacts
        .find((c) => c.id === "mara")
        .notes[0].body.includes("openseo.so/backlink-checker"),
    );
    await press("Review draft", row);
    assert.equal(
      await field("To", dialog).inputValue(),
      "mara@stackweekly.example",
    );
    await press("Save draft", dialog);
    await goApp("Publisher tracker");
    await nav("Prepared pitches");
    await press(/^Awaiting link 1/);
    await field("Publication")
      .locator('option[value="waiting"]:checked')
      .waitFor({ state: "attached" });
    await press("Mark link live", row);
    await see("No pending links");
    await press(/^Link live 1/);
    await visible(row);
    assert.equal(await field("Publication").inputValue(), "live");
    assert.equal(
      (await read()).tasks.find((t) => t.id === pitch.taskId).done,
      true,
    );
    await press("New pitch");
    await visible(dialog);
    const dealField = field("OpenCRM deal", dialog);
    const dealId = await dealField.inputValue();
    assert.ok(dealId);
    assert.equal(
      await dealField.locator('option[value="deal-remy"]').count(),
      0,
    );
    await field("Target URL", dialog).selectOption(
      "openseo.so/keyword-generator",
    );
    await press("Add to queue", dialog);
    await visible(button("Prepare pitch").first());
    assert.equal(
      (await read()).custom.pitches[0].targetUrl,
      "openseo.so/keyword-generator",
    );
    assert.equal((await read()).custom.pitches[0].dealId, dealId);
    await goApp("All apps");
    await visible(by("link", "Open Publisher tracker"));
    step(
      "custom tracker, pitch, five-day task, draft, live link and pinned sixth app",
    );
    // Tabs on this origin share one browser-local workspace. A reset from
    // either tab clears the other tab's old record and dialog.
    const second = await context.newPage();
    await second.goto(origin + "/#/crm/contacts/mara");
    await visible(second.getByRole("dialog"));
    if (!phone) await page.bringToFront();
    await reset();
    await visible(
      second.getByText(welcomeTitle, {
        exact: true,
      }),
    );
    await second.close();
    const clean = await read();
    assert.notEqual(clean.session, original.session);
    assert.equal(clean.custom, undefined);
    assert.equal(clean.contacts.length, original.contacts.length);
    assert.equal(clean.drafts.length, original.drafts.length);
    assert.equal(clean.meetings.length, original.meetings.length);
    assert.equal(clean.reports.length, original.reports.length);
    assert.deepEqual(clean.tracked, original.tracked);
    assert.equal(clean.builderIntroSeen, false);
    await page.reload();
    await see(welcomeTitle);
    assert.equal((await read()).session, clean.session);
    step("cross-tab reset and renewed first visit");
    if (name === "desktop") {
      await page.evaluate(() =>
        localStorage.setItem(
          "everyapp-demo:openseo:v1",
          '{"session":"broken","contacts":[],"keywords":[]}',
        ),
      );
      await page.reload();
      await see(welcomeTitle);
      assert.equal((await read()).contacts.length, original.contacts.length);
      await page.addInitScript(() =>
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("Storage denied", "SecurityError");
          },
        }),
      );
      await page.reload();
      await press("Skip intro");
      await press("About this demo");
      await visible(page.getByText(/browser can’t save changes/));
      await page.keyboard.press("Escape");
      await click(by("link", "Open OpenMail"));
      await press("Open Which link for our free SEO tools roundup?");
      await see("Which link for our free SEO tools roundup?");
      await reset();
      step(
        "incomplete storage recovery and in-memory mode with storage denied",
      );
    }
    assert.equal(context.pages().length, 1);
    assert.equal((await context.cookies()).length, 0, "Demo wrote a cookie");
    assert.deepEqual(problems, []);
    console.log(
      "PASS",
      name,
      requests.length,
      "same-origin document/asset GETs,",
      new Set(requests).size,
      "unique paths, no service calls or browser errors",
    );
  } catch (e) {
    console.error("FAILED", name, page.url(), problems);
    await shot("failure").catch(() => {});
    throw e;
  } finally {
    await browser.close();
  }
}

const names = process.argv.slice(2);
for (const name of names)
  assert.ok(
    runs.some((r) => r.name === name),
    "Unknown browser run " + name,
  );
for (const run of runs)
  if (!names.length || names.includes(run.name)) await journey(run);
