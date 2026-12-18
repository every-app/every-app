// Layout-shift regression tests for Home startup syncing: drives the built Electron app against a
// staggered mock API (fast /meetings, slower /calendar/upcoming) and verifies:
// 1. Cold start with 1 day / 2 events has CLS === 0 and stable sidebar footer height.
// 2. Cold start with 0 calendar events (previously a -172px collapse) has CLS === 0.
// 3. Slow calendar (> 1.5s) still releases Notes via the timeout fallback without blocking.
// 4. DictationCard renders with Optic grid layout on Home, and DictationBar is opaque in light & dark.
// 5. A window that opens again on its local copy shows Notes before Scribe answers, with CLS === 0.

import { _electron as electron, expect, test } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(__dirname, "..");

const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
tomorrow.setHours(9, 0, 0, 0);
const evStart = tomorrow.toISOString();
const evEnd = new Date(tomorrow.getTime() + 30 * 60_000).toISOString();

const meetings = Array.from({ length: 12 }, (_, i) => ({
  id: `m-${i + 1}`,
  title: `Sync meeting ${i + 1}`,
  startsAt: new Date(Date.now() - (i + 1) * 12 * 3600_000).toISOString(),
  endsAt: null,
  status: "done",
  visibility: "private",
  ownerUserId: "u-1",
  ownerEmail: "ben@everyapp.team",
  attendeeCount: 2,
  mine: true,
}));

interface MockConfig {
  calendarDelayMs: number;
  calendarEvents: "one-day" | "empty";
  /** Answer GET /api/v1/sync (a Scribe with the route), this many ms late. */
  syncDelayMs?: number;
}

/** Every path the mock was asked for, in order. */
const asked: string[] = [];

function startStaggeredMock(config: MockConfig): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    asked.push(url.pathname);
    const delays: Record<string, number> = {
      "/api/v1/me": 180,
      "/api/v1/folders": 300,
      "/api/v1/meetings": 420,
      "/api/v1/calendar/upcoming": config.calendarDelayMs,
      "/api/v1/sync": config.syncDelayMs ?? 0,
    };
    await new Promise((r) => setTimeout(r, delays[url.pathname] ?? 80));
    // A Scribe from before GET /sync: the window fills its local copy from the lists instead, and
    // keeps the meetings' pages ready.
    const page = meetings.find((m) => url.pathname === `/api/v1/meetings/${m.id}`);
    const known = ["/api/v1/me", "/api/v1/folders", "/api/v1/meetings", "/api/v1/templates", "/api/v1/calendar/upcoming"];
    if (config.syncDelayMs !== undefined) known.push("/api/v1/sync");
    if (!page && !known.includes(url.pathname)) {
      res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    if (page) {
      const template = { id: "general", name: "General", chosen: false };
      res.end(JSON.stringify({ meeting: { ...page, attendees: [], folders: [], template, segments: [], notes: null, jottings: null, shareLinks: [] } }));
      return;
    }
    if (url.pathname === "/api/v1/me") {
      res.end(
        JSON.stringify({
          user: { id: "u-1", email: "ben@everyapp.team", orgName: "EveryApp Team" },
          calendar: { available: true, connected: true },
          google: { connected: true, connectUrl: null },
        }),
      );
      return;
    }
    if (url.pathname === "/api/v1/folders") {
      res.end(JSON.stringify({ folders: [] }));
      return;
    }
    if (url.pathname === "/api/v1/sync") {
      const version = "v1";
      if (url.searchParams.get("have") === version) return void res.end(JSON.stringify({ version, unchanged: true }));
      const rows = meetings.map((m) => ({ ...m, folderIds: [], version: "1" }));
      res.end(JSON.stringify({ version, viewer: { id: "u-1" }, meetings: rows, folders: [], templates: [], settings: { defaultTemplateId: "general" } }));
      return;
    }
    if (url.pathname === "/api/v1/templates") {
      res.end(JSON.stringify({ templates: [], defaultTemplateId: "general" }));
      return;
    }
    if (url.pathname === "/api/v1/meetings") {
      res.end(JSON.stringify({ meetings, nextCursor: null }));
      return;
    }
    if (url.pathname === "/api/v1/calendar/upcoming") {
      const events =
        config.calendarEvents === "empty"
          ? []
          : [
              {
                id: "ev-1",
                title: "Tomorrow standup",
                start: evStart,
                end: evEnd,
                attendees: [{ email: "a@example.com" }, { email: "b@example.com" }],
                conferenceUrl: null,
                location: null,
              },
            ];
      res.end(JSON.stringify({ connected: true, calendar: { available: true, connected: true }, events }));
      return;
    }
    res.end(JSON.stringify({}));
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      done({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections();
            server.close(() => r());
          }),
      });
    });
  });
}

async function launch(apiUrl: string, userData: string) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, {
    EVERYAPP_DESKTOP_DEV_APP_URL: apiUrl,
    EVERYAPP_DESKTOP_DEV_TOKEN: "e2e-layout-token",
    EVERYAPP_DESKTOP_HELPER_PATH: "",
  });
  const args = [root, `--user-data-dir=${userData}`];
  if (process.platform === "linux") args.push("--no-sandbox");
  const app = await electron.launch({ executablePath: require("electron") as unknown as string, args, env, cwd: root });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 800));
  return { app, page };
}

const installClsObserver = () => {
  const w = window as unknown as { __cls?: number };
  w.__cls = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as Array<PerformanceEntry & { hadRecentInput?: boolean; value?: number }>) {
      if (!entry.hadRecentInput && typeof entry.value === "number") w.__cls = (w.__cls ?? 0) + entry.value;
    }
  }).observe({ type: "layout-shift", buffered: true });
};

test("staggered Home startup has zero layout shift, handles empty/slow calendars, and styles DictationCard + DictationBar cleanly", async () => {
  const config: MockConfig = { calendarDelayMs: 850, calendarEvents: "one-day" };
  const mock = await startStaggeredMock(config);
  const userData = realpathSync(mkdtempSync(join(tmpdir(), "everyapp-layout-e2e-")));
  try {
    // Seed onboarding + dark theme.
    const seed = await launch(mock.url, userData);
    await seed.page.evaluate(() => {
      localStorage.setItem("everyapp.onboarded", "1");
      localStorage.setItem("theme-preference", "dark");
    });
    await seed.app.close();

    // 1. Cold start with 1 day / 1 event + DictationCard visible.
    const run1 = await launch(mock.url, userData);
    await run1.page.evaluate(installClsObserver);
    await expect(run1.page.locator(".o-mac-side-foot")).toBeVisible();
    const initialFootHeight = await run1.page.evaluate(
      () => Math.round(document.querySelector(".o-mac-side-foot")?.getBoundingClientRect().height ?? 0),
    );
    expect(initialFootHeight).toBeGreaterThan(0);
    await expect(run1.page.getByText("Tomorrow standup")).toBeVisible({ timeout: 10_000 });
    await expect(run1.page.getByText("Sync meeting 1", { exact: true })).toBeVisible();
    await run1.page.waitForTimeout(250);
    const settledFootHeight = await run1.page.evaluate(
      () => Math.round(document.querySelector(".o-mac-side-foot")?.getBoundingClientRect().height ?? 0),
    );
    expect(settledFootHeight).toBe(initialFootHeight);
    expect(await run1.page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0)).toBe(0);

    // DictationCard renders with Optic grid layout and padding on Home.
    const cardStyle = await run1.page.evaluate(() => {
      const card = document.querySelector(".o-mac-dictation-card");
      if (!card) return null;
      const s = getComputedStyle(card);
      return { display: s.display, paddingTop: s.paddingTop, paddingLeft: s.paddingLeft };
    });
    expect(cardStyle).toEqual({ display: "grid", paddingTop: "14px", paddingLeft: "20px" });

    // DictationBar surface is opaque in both dark and light Optic themes.
    for (const theme of ["openseo-dark", "openseo"] as const) {
      const bg = await run1.page.evaluate((t) => {
        document.documentElement.setAttribute("data-theme", t);
        const el = document.createElement("div");
        el.className = "o-mac-dictation-bar";
        document.body.appendChild(el);
        const color = getComputedStyle(el).backgroundColor;
        el.remove();
        return color;
      }, theme);
      expect(bg).toMatch(/^rgb\(\d+,\s*\d+,\s*\d+\)$/);
    }
    await run1.app.close();

    // 2. Cold start with 0 calendar events (previously a -172px jump).
    config.calendarEvents = "empty";
    const run2 = await launch(mock.url, userData);
    await run2.page.evaluate(installClsObserver);
    await expect(run2.page.getByText("Nothing on your calendar for the next few days.")).toBeVisible({ timeout: 10_000 });
    await expect(run2.page.getByText("Sync meeting 1", { exact: true })).toBeVisible();
    await run2.page.waitForTimeout(250);
    expect(await run2.page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0)).toBe(0);
    await run2.app.close();

    // 3. Slow calendar (> 1.5s) at narrow 720px width: Notes reveals via the timeout fallback
    // before calendar answers, and Coming up preserves its narrow reserved height (184px) so
    // Notes stays pinned when the late response lands.
    config.calendarEvents = "one-day";
    config.calendarDelayMs = 2400;
    const run3 = await launch(mock.url, userData);
    await run3.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(720, 720));
    await run3.page.evaluate(installClsObserver);
    await expect(run3.page.getByText("Sync meeting 1", { exact: true })).toBeVisible({ timeout: 2200 });
    const notesYBeforeCalendar = await run3.page.evaluate(
      () => Math.round(document.querySelector(".o-notes")?.getBoundingClientRect().y ?? 0),
    );
    await expect(run3.page.getByText("Tomorrow standup")).toBeVisible({ timeout: 5_000 });
    await run3.page.waitForTimeout(200);
    const notesYAfterCalendar = await run3.page.evaluate(
      () => Math.round(document.querySelector(".o-notes")?.getBoundingClientRect().y ?? 0),
    );
    expect(notesYAfterCalendar).toBe(notesYBeforeCalendar);
    expect(await run3.page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0)).toBe(0);
    await run3.app.close();

    // 4. The window opens again on a local copy (a reload: a dev build keeps no sign-in from one
    // launch to the next). Notes are there from the copy while Scribe's answer is still seconds
    // away, no list is asked for, and nothing moves when the answers arrive.
    config.calendarDelayMs = 850;
    config.syncDelayMs = 0;
    asked.length = 0;
    const run4 = await launch(mock.url, userData);
    await expect(run4.page.getByText("Sync meeting 1", { exact: true })).toBeVisible({ timeout: 10_000 });
    // The pages are fetched behind the lists; by then the lists are on disk.
    await expect.poll(() => asked.filter((path) => /^\/api\/v1\/meetings\/m-\d+$/.test(path)).length, { timeout: 15_000 }).toBe(meetings.length);
    await run4.page.waitForTimeout(500);
    config.syncDelayMs = 6000;
    asked.length = 0;
    await run4.page.reload();
    await run4.page.evaluate(installClsObserver);
    await expect(run4.page.getByText("Sync meeting 1", { exact: true })).toBeVisible({ timeout: 3000 });
    expect(asked.filter((path) => path === "/api/v1/meetings")).toEqual([]);
    await expect(run4.page.getByText("Tomorrow standup")).toBeVisible({ timeout: 5_000 });
    await run4.page.waitForTimeout(250);
    expect(await run4.page.evaluate(() => (window as unknown as { __cls?: number }).__cls ?? 0)).toBe(0);
    await run4.app.close();
  } finally {
    await mock.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
