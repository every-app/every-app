import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { makeTestHome } from "@/test/home";
import { handleInterrupt } from "@/lib/interrupt";
import { WorkerReaders } from "./workerReaders";
import type { CfCall } from "./runner";

let dir: string;
let readers: WorkerReaders;
beforeEach(async () => {
  dir = makeTestHome();
  readers = new WorkerReaders();
  await fs.mkdir(path.join(dir, "dist"));
  await fs.writeFile(path.join(dir, "dist/index.mjs"), `
    export class CliExit extends Error {}
    let runs = 0;
    export async function runMain(args) {
      if (args[4] === "hang") return new Promise(() => {});
      if (args[4] === "crash") process.exit(1);
      if (args[4] === "missing") {
        console.error("This Worker does not exist [code: 10007]");
        throw new Error();
      }
      console.log(JSON.stringify([process.pid, ++runs, process.env.CLOUDFLARE_ACCOUNT_ID, args[4]]));
      console.error(args[4]);
    }
  `);
});

afterEach(async () => {
  await readers.close();
  await fs.rm(dir, { recursive: true, force: true });
});

function read(name: string, options: Partial<CfCall> = {}, account = "first") {
  const args = ["workers", "secrets", "list", "--worker", name];
  return readers.run(
    { plane: "account", mode: "json", args, ...options },
    { path: path.join(dir, "bin/cf"), version: "1.0.0", source: "cli" },
    args, dir, { CLOUDFLARE_ACCOUNT_ID: account }, options.timeoutMs ?? 5_000,
  );
}

it("reuses the process but neither output nor answers, and reaps it at the end", async () => {
  const a = await read("a");
  const b = await read("b");
  const [pid] = JSON.parse(a!.stdout);
  expect(JSON.parse(a!.stdout)).toEqual([pid, 1, "first", "a"]);
  expect(JSON.parse(b!.stdout)).toEqual([pid, 2, "first", "b"]);
  expect(b!.stderr.trim()).toBe("b");
  await readers.close();
  await expect(read("late")).rejects.toMatchObject({ name: "CancelledError" });
  expect(() => process.kill(pid, 0)).toThrow();
});

it("leaves other accounts, overrides, project calls, and excess concurrency to the runner", async () => {
  const results = await Promise.all(["one", "two", "three", "four", "five"].map((name) => read(name)));
  expect(new Set(results.slice(0, 4).map((r) => JSON.parse(r!.stdout)[0])).size).toBe(4);
  expect(results.at(-1)).toBeUndefined();
  expect(await read("app", {}, "other")).toBeUndefined();
  expect(await read("app", { env: {} })).toBeUndefined();
  expect(await read("app", { plane: "project" })).toBeUndefined();
  expect(await read("--help")).toBeUndefined();
});

it("keeps cf errors typed, retires failed readers, and falls back when IPC disappears", async () => {
  await expect(read("missing")).rejects.toMatchObject({ name: "CfError", kind: "not_found" });
  expect(JSON.parse((await read("ok"))!.stdout)[1]).toBe(1);
  expect(await read("crash")).toBeUndefined();
  expect(await read("next")).toBeUndefined();
});

it("honors the per-call timeout", async () => {
  await expect(read("hang", { timeoutMs: 100 })).rejects.toMatchObject({ name: "CfTimeoutError" });
});

it("tracks idle readers for Ctrl+C as well", async () => {
  const [pid] = JSON.parse((await read("idle"))!.stdout);
  let code = 0;
  await handleInterrupt("SIGINT", { exit: (value) => { code = value; } });
  expect(code).toBe(130);
  expect(() => process.kill(pid, 0)).toThrow();
});
