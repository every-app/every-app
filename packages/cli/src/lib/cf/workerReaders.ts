import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CancelledError } from "@/lib/errors";
import { packageDir } from "@/lib/checkout";
import { isInterrupted, trackChild } from "@/lib/interrupt";
import { diagnosticRedactor } from "@/lib/output/diagnostics";
import { PROCESS_GROUPS, stopChild } from "@/lib/longRunning";
import { abortedCfError, CfError, CfTimeoutError, parseCfOutput } from "./errors";
import type { CfBinary } from "./bin";
import type { CfCall, CfResult } from "./runner";

interface Reply {
  code: number;
  stdout: string;
  stderr: string;
}

const reader = path.join(packageDir(path.dirname(fileURLToPath(import.meta.url))), "bin", "cf-reader.mjs");

/** Only the two Worker reads used by status, with their exact arguments. */
function reusable(call: CfCall, args: string[]): boolean {
  if (call.plane !== "account" || call.mode !== "json" || call.files || call.local ||
      call.env || call.onOutput || call.stdoutFile || call.cwd || call.cliCf) return false;
  if (args[0] !== "workers" || args[2] !== "list" || args[3] !== "--worker" ||
      !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(args[4] ?? "")) return false;
  return (args[1] === "secrets" && args.length === 5) ||
    (args[1] === "deployments" && args.length === 7 && args[5] === "--per-page" && args[6] === "10");
}

/**
 * Reuse the pinned CLI for a report, never the answers. Each child runs
 * one command at a time. Returning undefined uses the ordinary cf runner.
 */
export class WorkerReaders {
  private readonly children = new Map<ChildProcess, Promise<void>>();
  private idle: ChildProcess[] = [];
  private account?: string;
  private disabled = false;
  private closed = false;

  private checkOpen() {
    if (this.closed || isInterrupted()) throw new CancelledError("Status check stopped.");
  }

  async run(call: CfCall, binary: CfBinary, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeout: number):
    Promise<CfResult | undefined> {
    this.checkOpen();
    const account = env["CLOUDFLARE_ACCOUNT_ID"];
    if (this.disabled || !account || binary.source !== "cli" ||
        binary.version !== "1.0.0" || !reusable(call, args)) return;
    this.account ??= account;
    if (account !== this.account) return;

    let child = this.idle.pop();
    if (!child) {
      if (this.children.size >= 4) return;
      const entry = path.resolve(path.dirname(binary.path), "../dist/index.mjs");
      child = fork(reader, [entry], {
        cwd, env, execArgv: [], detached: PROCESS_GROUPS, stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      this.track(child);
    }
    const command = ["cf", ...args].join(" ");
    const answer = await this.read(child, args, command, timeout);
    this.checkOpen();
    if (!answer) {
      // An incompatible CLI or broken IPC must not make a read unavailable.
      this.disabled = true;
      if (child.exitCode === null && child.signalCode === null) stopChild(child, PROCESS_GROUPS);
      return;
    }
    const { code, stderr, stdout } = answer;
    if (code !== 0) {
      stopChild(child, PROCESS_GROUPS);
      throw new CfError(parseCfOutput(stderr, stdout), { exitCode: code, stderr, stdout }, diagnosticRedactor(env));
    }
    this.idle.push(child);
    const aborted = abortedCfError(command, stderr);
    if (aborted) throw aborted;
    return { stdout, stderr, stoppedByWatchdog: false };
  }

  private track(child: ChildProcess) {
    const untrack = trackChild(child, PROCESS_GROUPS);
    this.children.set(child, new Promise<void>((resolve) => {
      child.once("close", () => {
        this.idle = this.idle.filter((idle) => idle !== child);
        this.children.delete(child);
        untrack();
        resolve();
      });
    }));
  }

  private read(child: ChildProcess, args: string[], command: string, timeout: number) {
    return new Promise<Reply | undefined>((resolve, reject) => {
      const finish = (answer?: Reply, error?: Error) => {
        clearTimeout(timer);
        child.off("message", finish);
        child.off("close", failed);
        child.off("error", failed);
        if (error) reject(error);
        else resolve(answer);
      };
      const failed = () => finish();
      const timer = setTimeout(() => {
        stopChild(child, PROCESS_GROUPS);
        finish(undefined, new CfTimeoutError(command, timeout));
      }, timeout);
      child.once("message", finish);
      child.once("error", failed);
      child.once("close", failed);
      child.send(args, (error) => { if (error) failed(); });
    });
  }

  async close() {
    this.closed = true;
    for (const child of this.children.keys()) stopChild(child, PROCESS_GROUPS);
    await Promise.all(this.children.values());
  }
}
