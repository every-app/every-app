// End-to-end smoke of the real app: main, preload and renderer as built (`pnpm build`), the fake
// helper for audio, and an in-memory mock of /api/v1. It runs with its own temporary
// --user-data-dir, so it never takes the installed Every App Dev's single-instance lock or touches its
// settings, sign-in or logs. On failure it keeps a screenshot and a Playwright trace
// (test-results/e2e, uploaded by CI).

import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

// Playwright loads this spec as CommonJS (desktop/ isn't "type": "module").
const root = resolve(__dirname, "..");

/** The mock /api/v1 (e2e/mock-api.mjs) in its own Node process, driven over HTTP. */
class Mock {
  private constructor(
    readonly url: string,
    private readonly child: ChildProcess,
  ) {}

  static start(): Promise<Mock> {
    const child = spawn(process.execPath, [join(__dirname, "mock-api.mjs")], { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
    return new Promise((done, fail) => {
      child.once("exit", (code) => fail(new Error(`the mock API exited (${code})`)));
      child.stdout!.on("data", (chunk: Buffer) => {
        const url = /on (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString())?.[1];
        if (url) done(new Mock(url, child));
      });
    });
  }

  async setMode(mode: "online" | "offline" | "unauthorized"): Promise<void> {
    const res = await fetch(`${this.url}/__mock/mode`, { method: "POST", body: JSON.stringify({ mode }) });
    if (!res.ok) throw new Error(`mode ${mode}: HTTP ${res.status}`);
  }

  /** Hold every answer to a meeting's page (GET /meetings/:id), until released. */
  async holdPages(hold: boolean): Promise<void> {
    const res = await fetch(`${this.url}/__mock/pages`, { method: "POST", body: JSON.stringify({ hold }) });
    if (!res.ok) throw new Error(`pages ${hold}: HTTP ${res.status}`);
  }

  async requests(): Promise<string[]> {
    return (await this.log()).requests;
  }

  async log(): Promise<{ requests: string[]; segmentBatches: { meetingId: string; count: number; seqs: number[]; refused: boolean }[] }> {
    return (await (await fetch(`${this.url}/__mock/requests`)).json()) as never;
  }

  /** The seqs of the segments the mock holds for a meeting. */
  async segmentSeqs(meetingId: string): Promise<number[]> {
    const res = await fetch(`${this.url}/api/v1/meetings/${encodeURIComponent(meetingId)}`, { headers: { authorization: "Bearer e2e" } });
    const body = (await res.json()) as { meeting: { segments: { seq: number }[] } };
    return body.meeting.segments.map((s) => s.seq).sort((a, b) => a - b);
  }

  close(): void {
    this.child.kill();
  }
}

let mock: Mock;
let burstFile: string;

/** Main's connection state: "online", "offline" or "signin-needed". */
async function connectionState(): Promise<string> {
  return page.evaluate(async () => {
    const bridge = (window as unknown as { everyapp: { "state:get"(): Promise<{ connection: string }> } }).everyapp;
    return (await bridge["state:get"]()).connection;
  });
}

/** Main's view of the recording (the window's own state:get), e.g. "recording", "stopping", "idle". */
async function recordingState(): Promise<string> {
  return page.evaluate(async () => {
    const bridge = (window as unknown as { everyapp: { "state:get"(): Promise<{ recording: { state: string } }> } }).everyapp;
    return (await bridge["state:get"]()).recording.state;
  });
}
let app: ElectronApplication;
let page: Page;
let userData: string;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  mock = await Mock.start();
  userData = realpathSync(mkdtempSync(join(tmpdir(), "everyapp-e2e-")));
  burstFile = join(userData, "burst");
  // A new profile transcribes on this Mac, with a model that isn't downloaded here: recording would
  // be refused. The fake helper needs none, so this profile is one that chose OpenAI.
  writeFileSync(join(userData, "settings.json"), JSON.stringify({ transcriber: "openai" }));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, {
    EVERYAPP_DESKTOP_DEV_APP_URL: mock.url,
    EVERYAPP_DESKTOP_DEV_TOKEN: "e2e-token",
    FAKE_HELPER_LINE_MS: "600",
    // A fake updater that finds and "downloads" this version at launch (dev builds only).
    EVERYAPP_DESKTOP_E2E_FAKE_UPDATE: "9.9.9",
    // While this file exists, the fake helper makes a transcript line every 20 ms.
    FAKE_HELPER_BURST_FILE: burstFile,
    // No real recorder, ever: the unpackaged app runs scripts/fake-helper.mjs unless this is set.
    EVERYAPP_DESKTOP_HELPER_PATH: "",
  });
  const args = [root, `--user-data-dir=${userData}`];
  // GitHub's Linux runners can't use Chromium's setuid sandbox.
  if (process.platform === "linux") args.push("--no-sandbox");
  app = await electron.launch({ executablePath: require("electron") as unknown as string, args, env, cwd: root });
  await app.context().tracing.start({ screenshots: true, snapshots: true });
  page = await app.firstWindow();
  // Never steal focus for long: the window shows (rendering needs it) but stays where it is.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1200, 800));
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status !== testInfo.expectedStatus && page && !page.isClosed()) {
    await page.screenshot({ path: testInfo.outputPath("failure.png") }).catch(() => {});
    await app.context().tracing.stop({ path: testInfo.outputPath("trace.zip") }).catch(() => {});
    await app.context().tracing.start({ screenshots: true, snapshots: true }).catch(() => {});
  }
});

test.afterAll(async () => {
  await app?.context().tracing.stop().catch(() => {});
  await app?.close().catch(() => {});
  mock?.close();
  if (userData) rmSync(userData, { recursive: true, force: true });
});

test("launches signed in through the dev env, shows first-run, then Home", async () => {
  // First run asks for permissions (Continue waits for the mic, which CI can't grant): it shows,
  // then it's skipped the way a finished onboarding is remembered.
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible();
  await page.evaluate(() => localStorage.setItem("everyapp.onboarded", "1"));
  await page.reload();
  await expect(page.getByText("Coming up")).toBeVisible();
  await expect(page.getByRole("row", { name: /Northwind pricing follow-up/ })).toBeVisible();
  // The profile is the temp one: main wrote its files there.
  const where = await app.evaluate(({ app: a }) => a.getPath("userData"));
  expect(where).toBe(userData);
});

test("opens a meeting and switches its tabs", async () => {
  await page.getByRole("row", { name: /Northwind pricing follow-up/ }).click();
  for (const name of ["Transcript", "Your jottings", "Notes"]) {
    const tab = page.getByRole("tab", { name });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
  }
});

/** What Scribe was asked, in order. (The calendar is main's, on a timer of its own.) */
const asked = async () => (await mock.requests()).filter((r) => !r.includes("/calendar/"));

/**
 * The sync has a timer of its own: every 5 s with the window in front. A test that counts requests
 * can't tell one of those from one a page started, so for its length the window is behind another
 * app, as far as the page can tell: the 5-minute timer. A return to the front always syncs, and its
 * answer is what moves the timer, so one is sent and waited for, and then for nothing more to be on
 * its way. The same on the way back, also when `counted` fails.
 */
async function behindAnotherApp(counted: () => Promise<void>): Promise<void> {
  const syncs = async () => (await asked()).filter((r) => r === "GET /api/v1/sync").length;
  const focus = () => page.evaluate(() => void window.dispatchEvent(new Event("focus")));
  const synced = async () => {
    const before = await syncs();
    await focus();
    // (Asked again while none has arrived: a sync already on its way takes the first one in.)
    await expect.poll(async () => (await syncs()) > before || (await focus(), false), { intervals: [300], timeout: 15_000 }).toBe(true);
    let last = -1;
    await expect
      .poll(
        async () => {
          const now = (await asked()).length;
          const quiet = now === last;
          last = now;
          return quiet;
        },
        { intervals: [700], timeout: 20_000 },
      )
      .toBe(true);
  };
  await page.evaluate(() => void (document.hasFocus = () => false));
  await synced();
  try {
    await counted();
  } finally {
    await page.evaluate(() => void delete (document as Partial<Document>).hasFocus);
    await synced();
  }
}

test("the lists come from the local copy: one sync, kept on disk, nothing fetched to change pages", async () => {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByRole("row", { name: /Northwind pricing follow-up/ })).toBeVisible();
  expect(await mock.requests()).toContain("GET /api/v1/sync");
  // Main keeps the copy in the profile, one file for this Scribe.
  const files = () => {
    try {
      return readdirSync(join(userData, "store")).filter((name) => name.endsWith(".sqlite")).length;
    } catch {
      return 0;
    }
  };
  await expect.poll(files).toBe(1);
  // The meeting pages follow the lists in the background (a done meeting's, without opening it).
  await expect.poll(async () => (await mock.requests()).includes("GET /api/v1/meetings/m-3"), { timeout: 15_000 }).toBe(true);
  const listRequests = async () => (await mock.requests()).filter((r) => /^GET \/api\/v1\/(meetings|folders|templates)$/.test(r)).length;
  if (!process.env.MOCK_NO_SYNC) expect(await listRequests()).toBe(0);
  // Once the pages have all arrived, changing page asks Scribe for nothing: no list, no sync, no
  // account, and no page for a meeting whose stored one is current. (The sync's own timer is the
  // slow one meanwhile.)
  await behindAnotherApp(async () => {
    const before = (await asked()).length;
    await page.getByRole("button", { name: "Shared with me" }).click();
    await expect(page.getByRole("row", { name: /Q4 roadmap review/ })).toBeVisible();
    await page.getByRole("button", { name: "Customer calls" }).click();
    await expect(page.getByRole("heading", { name: "Customer calls" })).toBeVisible();
    await expect(page.getByRole("row").first()).toBeVisible();
    await page.getByRole("button", { name: "Templates" }).click();
    await expect(page.getByRole("heading", { name: "Templates", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Home" }).click();
    await expect(page.getByText("Coming up")).toBeVisible();
    expect((await asked()).slice(before)).toEqual([]);
    // An older Scribe gives no versions: a meeting's page is asked for when it is opened.
    if (!process.env.MOCK_NO_SYNC) {
      // (A finished meeting: one whose notes are still being written is looked at again every few seconds.)
      await page.getByRole("row", { name: /Ana \/ Ben 1:1/ }).click();
      await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Ana / Ben 1:1");
      await page.getByRole("button", { name: "Home" }).click();
      await expect(page.getByText("Coming up")).toBeVisible();
      expect((await asked()).slice(before)).toEqual([]);
    }
  });
});

test("a request made for a sign-in that is over is refused before it reaches Scribe", async () => {
  type Bridge = { "api:call"(method: string, path: string, opts?: { session?: number }): Promise<unknown>; "api:sync"(have?: string, session?: number): Promise<unknown> };
  const reached = async () => (await asked()).filter((r) => r === "GET /api/v1/sync" || r === "GET /api/v1/me").length;
  await behindAnotherApp(async () => {
    const before = await reached();
    const refused = await page.evaluate(async () => {
      const bridge = (window as unknown as { everyapp: Bridge }).everyapp;
      const said = (call: Promise<unknown>) => call.then(() => "answered", (e: unknown) => String(e));
      // No local copy was ever given this number, as none is once main has closed it for a new sign-in.
      return [await said(bridge["api:call"]("GET", "api/v1/me", { session: 99_999 })), await said(bridge["api:sync"](undefined, 99_999))];
    });
    expect(refused[0]).toContain("that sign-in is over");
    expect(refused[1]).toContain("that sign-in is over");
    expect(await reached()).toBe(before);
  });
});

test("a rename shows in the list at once and reaches the server", async () => {
  await page.evaluate(() => (location.hash = "#/meetings/m-3"));
  const title = page.getByRole("textbox", { name: "Title" });
  await expect(title).toBeVisible();
  await title.fill("Renamed in the e2e");
  await title.press("Enter");
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByRole("row", { name: /Renamed in the e2e/ })).toBeVisible();
  await expect
    .poll(async () => {
      const res = await fetch(`${mock.url}/api/v1/meetings/m-3`, { headers: { authorization: "Bearer e2e" } });
      return ((await res.json()) as { meeting: { title: string } }).meeting.title;
    })
    .toBe("Renamed in the e2e");
});

test("⌘N records with the fake helper: jottings, live transcript, Stop", async () => {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  const notepad = page.getByRole("textbox", { name: "Your notes" });
  await notepad.click();
  await page.keyboard.type("- e2e jotting one\nsecond point");
  await page.getByRole("button", { name: /Transcript/ }).click();
  const drawer = page.getByRole("complementary", { name: "Live transcript" });
  await expect(drawer.getByText("Thanks everyone for joining.")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1200); // the notepad autosaves after an 800 ms pause
  await page.getByRole("button", { name: /^Stop$/ }).click();
  // Stop turns into "Finishing…" as soon as the stop begins (#40), so that alone doesn't mean the
  // helper is done: wait for main to say the recording is over, then for the requests it made.
  await expect.poll(recordingState, { timeout: 20_000 }).toBe("idle");
  await expect
    .poll(async () => (await mock.requests()).some((r) => /^POST \/api\/v1\/meetings\/[^/]+\/segments$/.test(r)), { timeout: 10_000 })
    .toBe(true);
  await expect
    .poll(async () => (await mock.requests()).some((r) => /^POST \/api\/v1\/meetings\/[^/]+\/finish$/.test(r)), { timeout: 10_000 })
    .toBe(true);
});

test("the jottings are still there after reopening the meeting", async () => {
  const meetingHash = await page.evaluate(() => location.hash);
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await page.evaluate((h) => (location.hash = h), meetingHash);
  await page.getByRole("tab", { name: "Your jottings" }).click();
  const jottings = page.getByRole("textbox", { name: "Your jottings" });
  await expect(jottings).toHaveValue(/e2e jotting one[\s\S]*second point/);
  // And the server has them (not just the window's cache).
  const id = decodeURIComponent(meetingHash.split("/").pop() ?? "");
  const stored = (await (await fetch(`${mock.url}/api/v1/meetings/${encodeURIComponent(id)}`, { headers: { authorization: "Bearer e2e" } })).json()) as {
    meeting: { jottings: { markdown: string } | null };
  };
  expect(stored.meeting.jottings?.markdown).toMatch(/e2e jotting one[\s\S]*second point/);
});

test("offline, a notepad opened again shows what was typed there, and all of it is saved when the app is back", async () => {
  // The page is open on its jottings tab, which the address may name after the meeting's id.
  const meetingHash = (await page.evaluate(() => location.hash)).split("?")[0]!;
  const id = decodeURIComponent(meetingHash.split("/").pop() ?? "");
  const jottings = page.getByRole("textbox", { name: "Your jottings" });
  const saved = async () => {
    const res = await fetch(`${mock.url}/api/v1/meetings/${encodeURIComponent(id)}`, { headers: { authorization: "Bearer e2e" } });
    return ((await res.json()) as { meeting: { jottings: { markdown: string } | null } }).meeting.jottings?.markdown ?? "";
  };
  await mock.setMode("offline");
  await jottings.fill(`${await jottings.inputValue()}\nadded offline`);
  // Leaving the page sends it at once; it can't be saved, and is held.
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await page.evaluate((h) => (location.hash = h), meetingHash);
  await page.getByRole("tab", { name: "Your jottings" }).click();
  // The local copy still has the text from before: the page shows what was typed.
  await expect(jottings).toHaveValue(/second point[\s\S]*added offline/);
  await jottings.fill(`${await jottings.inputValue()}\nand more`);
  await page.waitForTimeout(1200); // its save is tried, and fails too
  await mock.setMode("online");
  expect(await saved()).not.toMatch(/added offline/);
  await expect.poll(saved, { timeout: 30_000 }).toMatch(/second point[\s\S]*added offline[\s\S]*and more/);
  await expect.poll(connectionState, { timeout: 20_000 }).toBe("online");
});

test("a Settings switch persists across a reload", async () => {
  await page.evaluate(() => (location.hash = "#/settings"));
  const calls = page.getByRole("switch", { name: "Ask to record calls" });
  await expect(calls).toBeVisible();
  const before = await calls.getAttribute("aria-checked");
  await calls.click();
  const after = before === "true" ? "false" : "true";
  await expect(calls).toHaveAttribute("aria-checked", after);
  await page.reload();
  await expect(page.getByRole("switch", { name: "Ask to record calls" })).toHaveAttribute("aria-checked", after);
  // Main is the one that kept it, in the temp profile.
  expect(JSON.parse(readFileSync(join(userData, "settings.json"), "utf8")).callDetection).toBe(after === "true");
});

test("Settings → Check microphone & Mac audio runs live until Stop and names both devices", async () => {
  await page.evaluate(() => (location.hash = "#/settings"));
  const start = page.getByRole("button", { name: "Start check" });
  await expect(start).toBeVisible();
  await start.click();
  // The fake helper hears both sides from its first (100 ms) second, as "Fake Microphone" and
  // "Fake Speakers", and keeps going until Stop.
  const rows = page.getByRole("list", { name: "Microphone and Mac audio" });
  await expect(rows.locator('[data-side="mic"]')).toContainText("Fake Microphone");
  await expect(rows.locator('[data-side="system"]')).toContainText("Fake Speakers");
  await expect(rows.locator('[data-side="mic"]')).toContainText("Working", { timeout: 15_000 });
  await expect(rows.locator('[data-side="system"]')).toContainText("Working");
  await expect(page.getByRole("meter", { name: "Microphone level" })).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Check again" })).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole("meter")).toHaveCount(0);
  await expect(rows.locator('[data-side="system"]')).toContainText("Working");
});

/** Records a backlog of more than 60 segments while the app can't be reached. Returns the
 * meeting's id and every seq the helper produced. */
async function recordOfflineBacklog(): Promise<{ meetingId: string; seqs: () => Promise<number[]> }> {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __segs: number[]; __segsOff?: () => void; everyapp: { on(c: string, f: (e: { event: string; seq?: number }) => void): () => void } };
    // One listener at a time: an earlier backlog's listener would record every seq twice.
    w.__segsOff?.();
    w.__segs = [];
    w.__segsOff = w.everyapp.on("helper", (e) => {
      if (e.event === "transcript.segment" && typeof e.seq === "number") w.__segs.push(e.seq);
    });
  });
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  await expect.poll(recordingState).toBe("recording");
  const meetingId = decodeURIComponent((await page.evaluate(() => location.hash)).split("/").pop() ?? "");
  const seqs = () => page.evaluate(() => [...(window as unknown as { __segs: number[] }).__segs]);
  await mock.setMode("offline");
  writeFileSync(burstFile, "");
  // Distinct segments, so the backlog really is more than one batch of 50.
  await expect.poll(async () => new Set(await seqs()).size, { timeout: 15_000 }).toBeGreaterThan(60);
  rmSync(burstFile, { force: true });
  // Main noticed (the meeting page's own calls fail), so it will replay once the app is back.
  await expect.poll(connectionState, { timeout: 20_000 }).toBe("offline");
  return { meetingId, seqs };
}

/** Every segment POST (refused ones too) was ≤ 50, and /finish came after the last one. */
async function expectSavedInBatchesThenFinished(meetingId: string, produced: number[]) {
  await expect.poll(() => mock.segmentSeqs(meetingId), { timeout: 30_000 }).toEqual([...new Set(produced)].sort((a, b) => a - b));
  const log = await mock.log();
  const batches = log.segmentBatches.filter((b) => b.meetingId === meetingId);
  expect(batches.length).toBeGreaterThan(1);
  for (const b of batches) {
    expect(b.count, `a POST of ${b.count} segments`).toBeLessThanOrEqual(50);
    expect(b.refused).toBe(false);
  }
  await expect.poll(async () => (await mock.requests()).lastIndexOf(`POST /api/v1/meetings/${meetingId}/finish`), { timeout: 30_000 }).toBeGreaterThan(-1);
  const requests = await mock.requests();
  const lastSegments = requests.lastIndexOf(`POST /api/v1/meetings/${meetingId}/segments`);
  expect(requests.lastIndexOf(`POST /api/v1/meetings/${meetingId}/finish`)).toBeGreaterThan(lastSegments);
}

test("a backlog from an outage is saved in batches of ≤ 50 once the app is back, then finished", async () => {
  const { meetingId, seqs } = await recordOfflineBacklog();
  await mock.setMode("online");
  await expect.poll(connectionState, { timeout: 20_000 }).toBe("online");
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect.poll(recordingState, { timeout: 30_000 }).toBe("idle");
  await expectSavedInBatchesThenFinished(meetingId, await seqs());
});

test("a stop while still offline hands the backlog to main, which replays it in batches when back", async () => {
  const { meetingId, seqs } = await recordOfflineBacklog();
  await page.getByRole("button", { name: /^Stop$/ }).click(); // still offline
  await expect.poll(recordingState, { timeout: 30_000 }).toBe("idle");
  const produced = await seqs();
  // Main kept the hand-back on disk, in the temp profile.
  expect(readdirSync(join(userData, "pending")).length).toBe(1);
  await mock.setMode("online");
  await expectSavedInBatchesThenFinished(meetingId, produced);
  await expect.poll(() => readdirSync(join(userData, "pending")).length, { timeout: 10_000 }).toBe(0);
});

test("shows the offline banner when the app can't be reached, and clears it after", async () => {
  await mock.setMode("offline");
  await page.evaluate(() => (location.hash = "#/"));
  await page.reload(); // any /api/v1 call notices
  const banner = page.getByText("Offline. Recording continues, and notes sync when you're back.");
  await expect(banner).toBeVisible({ timeout: 15_000 });
  // Offline, after a reload: the lists and a meeting's notes still open, from the copy on disk.
  await expect(page.getByRole("row", { name: /Renamed in the e2e/ })).toBeVisible();
  await page.getByRole("row", { name: /Renamed in the e2e/ }).click();
  await expect(page.getByRole("heading", { name: "About them" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await page.evaluate(() => (location.hash = "#/"));
  await mock.setMode("online");
  await expect(banner).toBeHidden({ timeout: 20_000 });
});

test("while recording offline, the notepad stays and keeps taking notes (Codex V3)", async () => {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  const id = decodeURIComponent((await page.evaluate(() => location.hash)).split("/").pop() ?? "");
  const notepad = page.getByRole("textbox", { name: "Your notes" });
  await notepad.click();
  await page.keyboard.type("before the outage");
  await page.waitForTimeout(1200); // autosave
  await mock.setMode("offline");
  const banner = page.getByText("Offline. Recording continues, and notes sync when you're back.");
  await expect(banner).toBeVisible({ timeout: 20_000 });
  // The meeting refetches every 4 s while recording: a failed one must not replace the page.
  await page.waitForTimeout(5_000);
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  await expect(notepad).toBeVisible();
  await notepad.click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.type("\nduring the outage");
  await expect(notepad).toHaveValue(/before the outage[\s\S]*during the outage/);
  await mock.setMode("online");
  await expect(banner).toBeHidden({ timeout: 20_000 });
  // What was typed offline reaches the server once it's back.
  await expect
    .poll(
      async () => {
        const res = await fetch(`${mock.url}/api/v1/meetings/${encodeURIComponent(id)}`, { headers: { authorization: "Bearer e2e" } });
        const body = (await res.json()) as { meeting?: { jottings: { markdown: string } | null } };
        return body.meeting?.jottings?.markdown ?? "";
      },
      { timeout: 20_000 },
    )
    .toMatch(/during the outage/);
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect(page.getByRole("button", { name: /^Stop$/ })).toBeHidden({ timeout: 30_000 });
});

/** Types at the end of a notepad, wherever a click would have put the caret. */
async function typeAtEnd(notepad: Locator, text: string): Promise<void> {
  await notepad.focus();
  await notepad.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.type(text);
}

/** The notepad as the mock has it for a meeting (answered also while the app's own page requests are held). */
async function savedJottings(id: string): Promise<string> {
  const res = await fetch(`${mock.url}/api/v1/meetings/${encodeURIComponent(id)}`, { headers: { authorization: "Bearer e2e", "x-mock-now": "1" } });
  return ((await res.json()) as { meeting?: { jottings: { markdown: string } | null } }).meeting?.jottings?.markdown ?? "";
}

test("a recording's notepad, typed in before its page has loaded, keeps the notes saved before: the new text goes after them", async () => {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  // The meeting's page is slow: the notepad is there from the recording alone.
  await mock.holdPages(true);
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  const id = decodeURIComponent((await page.evaluate(() => location.hash)).split("?")[0]!.split("/").pop() ?? "");
  const jottingsPath = `/api/v1/meetings/${encodeURIComponent(id)}/jottings`;
  // Notes are saved for it that this window hasn't shown (written before the call, say).
  const put = await fetch(`${mock.url}${jottingsPath}`, {
    method: "PUT",
    headers: { authorization: "Bearer e2e", "content-type": "application/json" },
    body: JSON.stringify({ markdown: "- written before the call", updatedAt: new Date().toISOString() }),
  });
  expect(put.ok).toBe(true);
  const saves = async () => (await mock.requests()).filter((r) => r === `PUT ${jottingsPath}`).length;
  const notepad = page.getByRole("textbox", { name: "Your notes" });
  await expect(notepad).toHaveValue("");
  await notepad.click();
  await page.keyboard.type("typed at once");
  await page.waitForTimeout(1200); // a save would have gone out by now
  expect(await saves()).toBe(1); // only the one above: nothing is sent over notes not shown yet
  // The page arrives: the notepad shows the saved notes with what was typed after them, and saves that.
  await mock.holdPages(false);
  await expect(notepad).toHaveValue("- written before the call\ntyped at once", { timeout: 20_000 });
  await expect.poll(() => savedJottings(id), { timeout: 20_000 }).toBe("- written before the call\ntyped at once");
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect(page.getByRole("button", { name: /^Stop$/ })).toBeHidden({ timeout: 30_000 });
});

test("offline before a recording's page ever loaded: typed, left and opened again, the notepad shows what was typed, and all of it is saved", async () => {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await mock.holdPages(true);
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  const meetingHash = (await page.evaluate(() => location.hash)).split("?")[0]!;
  const id = decodeURIComponent(meetingHash.split("/").pop() ?? "");
  // The connection drops before the page was fetched.
  await mock.setMode("offline");
  const notepad = page.getByRole("textbox", { name: "Your notes" });
  await notepad.click();
  await page.keyboard.type("A B");
  // Leaving sends it; it can't be saved, and is held.
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await page.evaluate((h) => (location.hash = h), meetingHash);
  // The page still isn't there: what was typed is, and more is added to it.
  await expect(notepad).toHaveValue("A B");
  await typeAtEnd(notepad, " x");
  await expect(notepad).toHaveValue("A B x");
  await mock.holdPages(false);
  await mock.setMode("online");
  await expect.poll(() => savedJottings(id), { timeout: 30_000 }).toBe("A B x");
  await expect(notepad).toHaveValue("A B x");
  await expect.poll(connectionState, { timeout: 20_000 }).toBe("online");
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect(page.getByRole("button", { name: /^Stop$/ })).toBeHidden({ timeout: 30_000 });
});

test("shows the sign-in-again prompt, in place, when the token is refused; what the last sign-in asked for is refused after the new one", async () => {
  type Bridge = { "store:begin"(): Promise<number>; "api:call"(method: string, path: string, opts?: { session?: number }): Promise<unknown> };
  // A request bound to this sign-in, as the window's own are (a store's number): answered now.
  const asLast = (session: number) =>
    page.evaluate(async (n) => {
      const bridge = (window as unknown as { everyapp: Bridge }).everyapp;
      return bridge["api:call"]("GET", "api/v1/me", { session: n }).then(
        () => "answered",
        (e: unknown) => String(e),
      );
    }, session);
  const last = await page.evaluate(() => (window as unknown as { everyapp: Bridge }).everyapp["store:begin"]());
  expect(await asLast(last)).toBe("answered");
  await page.evaluate(() => (location.hash = "#/settings"));
  await expect(page.getByRole("switch", { name: "Ask to record calls" })).toBeVisible();
  await mock.setMode("unauthorized");
  await page.evaluate(() => (location.hash = "#/"));
  // A token sign-in asks for a new token (an OAuth one shows "Sign in again"); the page stays.
  await expect(page.getByLabel("New access token")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Coming up")).toBeVisible();
  // Signing in again with a working token clears it.
  await mock.setMode("online");
  await page.getByLabel("New access token").fill("e2e-token-2");
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await expect(page.getByLabel("New access token")).toBeHidden({ timeout: 15_000 });
  // The same request, held back until now: it would go out with the new sign-in's token.
  const mes = async () => (await mock.requests()).filter((r) => r === "GET /api/v1/me").length;
  const before = await mes();
  expect(await asLast(last)).toContain("that sign-in is over");
  expect(await mes()).toBe(before);
  // The new sign-in's own are answered, and the lists are back from its own sync.
  const next = await page.evaluate(() => (window as unknown as { everyapp: Bridge }).everyapp["store:begin"]());
  expect(await asLast(next)).toBe("answered");
  await expect(page.getByRole("row").first()).toBeVisible({ timeout: 15_000 });
});

test("signing in again during a recording: what is typed before the page is back goes after the notes saved so far, and what couldn't be saved is in the notepad again", async () => {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText("Coming up")).toBeVisible();
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  const id = decodeURIComponent((await page.evaluate(() => location.hash)).split("?")[0]!.split("/").pop() ?? "");
  const notepad = page.getByRole("textbox", { name: "Your notes" });
  await notepad.click();
  await page.keyboard.type("typed before the sign-in ended");
  await expect.poll(() => savedJottings(id), { timeout: 10_000 }).toBe("typed before the sign-in ended");
  // The token stops working; the new sign-in starts from an empty copy, and the page is slow to come back.
  await mock.setMode("unauthorized");
  await expect(page.getByLabel("New access token")).toBeVisible({ timeout: 15_000 });
  await mock.holdPages(true);
  await mock.setMode("online");
  await page.getByLabel("New access token").fill("e2e-token-3");
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await expect(page.getByLabel("New access token")).toBeHidden({ timeout: 15_000 });
  await expect(notepad).toHaveValue("");
  await notepad.click();
  await page.keyboard.type("typed after it");
  await page.waitForTimeout(1200); // a save would have gone out by now
  expect(await savedJottings(id)).toBe("typed before the sign-in ended");
  await mock.holdPages(false);
  await expect(notepad).toHaveValue("typed before the sign-in ended\ntyped after it", { timeout: 20_000 });
  await expect.poll(() => savedJottings(id), { timeout: 20_000 }).toBe("typed before the sign-in ended\ntyped after it");

  // Once more, this time with text the sign-in that ended couldn't save.
  await mock.setMode("unauthorized");
  await typeAtEnd(notepad, "\nunsaved when it ended");
  await expect(page.getByLabel("New access token")).toBeVisible({ timeout: 15_000 });
  await mock.holdPages(true);
  await mock.setMode("online");
  await page.getByLabel("New access token").fill("e2e-token-4");
  await page.getByRole("button", { name: /^Sign in$/ }).click();
  await expect(page.getByLabel("New access token")).toBeHidden({ timeout: 15_000 });
  // It is back in the notepad as soon as the new copy knows who signed in, before the page is.
  const all = "typed before the sign-in ended\ntyped after it\nunsaved when it ended";
  await expect(notepad).toHaveValue(all, { timeout: 15_000 });
  await typeAtEnd(notepad, ", and more");
  await mock.holdPages(false);
  await expect.poll(() => savedJottings(id), { timeout: 20_000 }).toBe(`${all}, and more`);
  await expect(notepad).toHaveValue(`${all}, and more`);
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect(page.getByRole("button", { name: /^Stop$/ })).toBeHidden({ timeout: 30_000 });
});

test("an update that downloaded is offered, and waits for the recording to end", async () => {
  type Snap = { updater: { state: string; version?: string; deferred?: boolean }; recording: { state: string } };
  const snap = () => page.evaluate(() => (window as unknown as { everyapp: { "state:get"(): Promise<unknown> } }).everyapp["state:get"]()) as Promise<Snap>;
  await expect.poll(async () => (await snap()).updater).toMatchObject({ state: "ready", version: "9.9.9" });
  // The window's quiet pill in the sidebar footer (#43).
  const pill = page.getByRole("status", { name: "Update" });
  await expect(pill).toContainText("Update ready");
  await expect(pill).toContainText("Version 9.9.9");
  await expect(pill.getByRole("button", { name: "Restart" })).toBeVisible();
  const menuLabels = () =>
    app.evaluate(({ Menu }) => {
      const out: string[] = [];
      const walk = (items: Electron.MenuItem[]) => items.forEach((i) => (out.push(i.label), i.submenu && walk(i.submenu.items)));
      walk(Menu.getApplicationMenu()?.items ?? []);
      return out;
    });
  expect(await menuLabels()).toContain("Restart to Update (9.9.9)");
  expect(await menuLabels()).toContain("Check for Updates…"); // always in the menu, feed or not
  // During a recording, asking to restart defers it; Stop offers it again.
  await page.evaluate(() => (location.hash = "#/"));
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  await expect.poll(async () => (await snap()).recording.state).toBe("recording");
  await expect(pill).toBeHidden(); // never while recording
  expect(await menuLabels()).toContain("Restart to Update (9.9.9) after this recording");
  const result = await page.evaluate(() => (window as unknown as { everyapp: { "update:install"(): Promise<{ deferred: boolean }> } }).everyapp["update:install"]());
  expect(result).toEqual({ deferred: true });
  expect((await snap()).updater.deferred).toBe(true);
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect.poll(async () => (await snap()).updater.deferred).toBe(false);
  expect(await menuLabels()).toContain("Restart to Update (9.9.9)");
  // After Stop, the pill offers the restart that was put off.
  await expect(pill).toContainText("Restart to update", { timeout: 15_000 });
});

test("Help → Reset Onboarding (dev builds) shows first run again", async () => {
  const clicked = await app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const i of items) {
        if (i.label === "Reset Onboarding") return i;
        const inner = i.submenu && find(i.submenu.items);
        if (inner) return inner;
      }
      return undefined;
    };
    const item = find(Menu.getApplicationMenu()?.items ?? []);
    item?.click();
    return !!item;
  });
  expect(clicked).toBe(true);
  await expect(page.getByRole("button", { name: "Continue" })).toBeVisible({ timeout: 15_000 });
  // Only the flag went: still signed in, settings kept.
  expect(JSON.parse(readFileSync(join(userData, "settings.json"), "utf8"))).toBeTruthy();
  await page.evaluate(() => {
    localStorage.setItem("everyapp.onboarded", "1");
    location.hash = "#/";
  });
  await page.reload();
  await expect(page.getByText("Coming up")).toBeVisible();
});
