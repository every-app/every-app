// The meeting card in the real app: its own window, drawn, and a click that joins and records.

import { _electron as electron, expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(__dirname, "..");

test("a meeting that just started brings up the card; Join & take notes opens the call and records", async ({}, testInfo) => {
  const mock = spawn(process.execPath, [join(__dirname, "mock-api.mjs")], { env: { ...process.env, PORT: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  const url = await new Promise<string>((done) => mock.stdout.on("data", (chunk: Buffer) => {
    const found = /on (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString())?.[1];
    if (found) done(found);
  }));
  const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const events = [
    { id: "ev-now", title: "Northwind weekly", start: at(-2), end: at(28), conferenceUrl: "https://meet.example.test/now", attendees: [] },
    { id: "ev-room", title: "A very long meeting title that can't possibly fit on one line of the card", start: at(0.5), end: at(30), attendees: [{ email: "a@example.test", self: true }, { email: "b@example.test", self: false }] },
  ];
  await fetch(`${url}/__mock/events`, { method: "POST", body: JSON.stringify({ events }) });

  const userData = realpathSync(mkdtempSync(join(tmpdir(), "everyapp-e2e-")));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && k !== "ELECTRON_RUN_AS_NODE")) as Record<string, string>;
  Object.assign(env, { EVERYAPP_DESKTOP_DEV_APP_URL: url, EVERYAPP_DESKTOP_DEV_TOKEN: "e2e-token", EVERYAPP_DESKTOP_E2E_SPEECH_URL: `${url}/v1`, EVERYAPP_DESKTOP_HELPER_PATH: "" });
  const args = [root, `--user-data-dir=${userData}`, ...(process.platform === "linux" ? ["--no-sandbox"] : [])];
  const app = await electron.launch({ executablePath: require("electron") as unknown as string, args, env, cwd: root });
  try {
    const find = () => app.windows().find((w) => w.url().includes("meetingPrompt.html"));
    await expect.poll(() => !!find(), { timeout: 20_000 }).toBe(true);
    const card = find()!;
    await expect(card.getByText("Northwind weekly")).toBeVisible();
    await expect(card.getByText(/Started 2 min ago/)).toBeVisible();
    await expect(card.getByRole("alert")).toHaveCount(2);
    await expect(card.getByRole("button", { name: "Join & take notes" })).toHaveCount(1);
    // Nothing is cut off: the window is as tall as what it draws.
    expect(await card.evaluate(() => document.querySelector("#root > div")!.scrollHeight <= window.innerHeight)).toBe(true);
    expect(await card.evaluate(() => Array.from(document.querySelectorAll("[role=alert]")).every((c) => c.scrollHeight <= c.clientHeight))).toBe(true);
    await card.screenshot({ path: testInfo.outputPath("cards.png"), omitBackground: true });

    await app.evaluate(({ shell }) => {
      const opened: string[] = ((globalThis as unknown as { opened: string[] }).opened = []);
      shell.openExternal = async (u: string) => void opened.push(u);
    });
    const main = app.windows().find((w) => w.url().includes("index.html"))!;
    await card.getByRole("button", { name: "Join & take notes" }).click();
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(["https://meet.example.test/now"]);
    await expect
      .poll(() => main.evaluate(async () => (await (window as unknown as { everyapp: { "state:get"(): Promise<{ recording: { state: string } }> } }).everyapp["state:get"]()).recording.state), { timeout: 15_000 })
      .toBe("recording");
    // Notes are being taken: the other card goes too.
    await expect.poll(() => !!find()).toBe(false);
  } finally {
    await app.close().catch(() => {});
    mock.kill();
    rmSync(userData, { recursive: true, force: true });
  }
});
