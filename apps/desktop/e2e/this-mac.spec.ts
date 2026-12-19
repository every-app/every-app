// End to end with no Gateway: the built app started with no sign-in at all uses the library on this
// Mac. First run, a recording with the fake helper (which posts to the library's server on
// 127.0.0.1), the meeting afterwards, and "Connect a Gateway" from Settings and back. The mock
// (e2e/mock-api.mjs) is here as the stand-in speech model and as the Gateway to connect to.

import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

const root = resolve(__dirname, "..");

let mockUrl: string;
let mock: ChildProcess;
let app: ElectronApplication;
let page: Page;
let userData: string;

const requests = async (): Promise<string[]> => ((await (await fetch(`${mockUrl}/__mock/requests`)).json()) as { requests: string[] }).requests;

async function snapshot(): Promise<{ recording: { state: string }; auth: { method?: string; status: string }; connection: string }> {
  return page.evaluate(async () => (window as unknown as { everyapp: { "state:get"(): Promise<never> } }).everyapp["state:get"]());
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  mock = spawn(process.execPath, [join(__dirname, "mock-api.mjs")], { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  mockUrl = await new Promise<string>((done, fail) => {
    mock.once("exit", (code) => fail(new Error(`the mock API exited (${code})`)));
    mock.stdout!.on("data", (chunk: Buffer) => {
      const url = /on (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString())?.[1];
      if (url) done(url);
    });
  });
  userData = realpathSync(mkdtempSync(join(tmpdir(), "everyapp-e2e-mac-")));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  delete env.ELECTRON_RUN_AS_NODE;
  // No dev sign-in: nothing tells the app about a Gateway.
  delete env.EVERYAPP_DESKTOP_DEV_APP_URL;
  delete env.EVERYAPP_DESKTOP_DEV_TOKEN;
  Object.assign(env, {
    EVERYAPP_DESKTOP_E2E_SPEECH_URL: `${mockUrl}/v1`,
    FAKE_HELPER_LINE_MS: "600",
    EVERYAPP_DESKTOP_HELPER_PATH: "",
  });
  const args = [root, `--user-data-dir=${userData}`];
  if (process.platform === "linux") args.push("--no-sandbox");
  app = await electron.launch({ executablePath: require("electron") as unknown as string, args, env, cwd: root });
  await app.context().tracing.start({ screenshots: true, snapshots: true });
  page = await app.firstWindow();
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
  mock?.kill();
  if (userData) rmSync(userData, { recursive: true, force: true });
});

test("starts with no Gateway: first run is three steps, then Home", async () => {
  await expect(page.getByText("Step 1 of 3")).toBeVisible();
  await expect(page.getByLabel("Your Gateway address")).toHaveCount(0);
  expect(await snapshot()).toMatchObject({ auth: { status: "signedIn", method: "local" }, connection: "online" });
  // Continue waits for the mic, which this machine can't grant: skipped as a finished first run.
  await page.evaluate(() => {
    localStorage.setItem("everyapp.onboarded", "1");
    localStorage.setItem("everyapp.dictationCard", "1");
  });
  await page.reload();
  await expect(page.getByText(/Your calendar shows here once an Every App Gateway is connected/)).toBeVisible();
  // No team: nothing shared, no templates for notes nobody writes.
  await expect(page.getByText("Shared with me")).toHaveCount(0);
  await expect(page.getByText("Templates")).toHaveCount(0);
  expect(existsSync(join(userData, "library", "library.sqlite"))).toBe(true);
});

test("records into the library on this Mac: notes, live transcript, Stop, and the meeting is done", async () => {
  await page.keyboard.press("Meta+n");
  await page.waitForURL(/#\/meetings\//);
  const notepad = page.getByRole("textbox", { name: "Your notes" });
  await expect(notepad).toHaveAttribute("placeholder", "Write notes as you go. They are kept with the transcript.");
  await notepad.click();
  await page.keyboard.type("- kept on this Mac");
  await page.getByRole("button", { name: /Transcript/ }).click();
  await expect(page.getByRole("complementary", { name: "Live transcript" }).getByText("Thanks everyone for joining.")).toBeVisible({ timeout: 15_000 });
  // A Gateway waits for Stop: the recording belongs to this Mac, and its Stop is on the app's pages.
  const meeting = await page.evaluate(() => location.hash);
  await page.evaluate(() => (location.hash = "#/settings"));
  await page.getByRole("button", { name: "Connect a Gateway" }).click();
  await expect(page.getByText("Stop the recording first. Then connect a Gateway.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Connect a Gateway" })).toHaveCount(0);
  await page.evaluate((hash) => (location.hash = hash), meeting);
  // Stopped right after the last key: the notepad's save lands after the recording's end.
  await notepad.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and the last words");
  await page.getByRole("button", { name: /^Stop$/ }).click();
  await expect.poll(async () => (await snapshot()).recording.state, { timeout: 20_000 }).toBe("idle");

  // What was typed is the meeting's notes, the last words included; the transcript is under its tab.
  await expect(page.getByText("kept on this Mac and the last words")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("tab", { name: "Your jottings" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Share/ })).toHaveCount(0);
  await page.getByRole("tab", { name: "Transcript" }).click();
  await expect(page.getByText("Thanks everyone for joining.")).toBeVisible();

  // Nothing of it went to a Gateway: the mock was asked only for the speech model's check.
  expect((await requests()).filter((r) => r.includes("/api/v1/"))).toEqual([]);
});

test("the meeting is in the list, findable, and still there after the app's window reloads", async () => {
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByRole("row", { name: /Meeting at/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("row", { name: /Meeting at/ })).toBeVisible();
  await page.evaluate(() => (location.hash = "#/search?q=joining"));
  await expect(page.getByText(/Thanks everyone for/).first()).toBeVisible();
});

test("Settings offers a Gateway as optional; Connect a Gateway opens over the app and Not now leads back", async () => {
  await page.evaluate(() => (location.hash = "#/settings"));
  await expect(page.getByText("Optional. Your meetings and dictation stay on this Mac without one.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await page.getByRole("button", { name: "Connect a Gateway" }).click();
  await expect(page.getByRole("heading", { name: "Connect a Gateway" })).toBeVisible();
  await expect(page.getByText(/The meetings already on this Mac stay on this Mac/)).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByText("Optional. Your meetings and dictation stay on this Mac without one.")).toBeVisible();
});

test("connecting a Gateway shows the Gateway's meetings; disconnecting brings this Mac's back", async () => {
  await page.getByRole("button", { name: "Connect a Gateway" }).click();
  await page.getByLabel("Your Gateway address").fill(mockUrl);
  await page.getByRole("button", { name: /Paste a token instead/ }).click();
  await page.getByLabel("Access token").fill("e2e-token");
  await page.getByLabel("Access token").press("Enter");
  // The page that asked is gone once the sign-in is in place, and the app is the Gateway's.
  await expect.poll(async () => (await snapshot()).auth.method, { timeout: 15_000 }).toBe("token");
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByRole("row", { name: /Northwind pricing follow-up/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Shared with me")).toBeVisible();
  await expect(page.getByText("kept on this Mac")).toHaveCount(0);

  await page.evaluate(() => (location.hash = "#/settings"));
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByText("Signed out. Showing the meetings kept on this Mac.")).toBeVisible();
  await expect.poll(async () => (await snapshot()).auth.method, { timeout: 15_000 }).toBe("local");
  await page.evaluate(() => (location.hash = "#/"));
  await expect(page.getByText(/Your calendar shows here once an Every App Gateway is connected/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("row", { name: /Northwind pricing follow-up/ })).toHaveCount(0);
  // This Mac's meeting, with its notes, is back.
  await page.getByRole("row", { name: /Meeting at/ }).click();
  await expect(page.getByText("kept on this Mac and the last words")).toBeVisible({ timeout: 15_000 });
});
