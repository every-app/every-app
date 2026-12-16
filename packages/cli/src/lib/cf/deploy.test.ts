import { describe, expect, it } from "vitest";
import { cfDeploy, whoChanged } from "./deploy";
import { CfError, parseCfOutput } from "./errors";
import type { CfCall, CfResult, CfRunner } from "./runner";

const now = Date.parse("2026-11-12T06:00:00Z");
const at = (iso: string) => Date.parse(iso);
const instant = async () => undefined;
const WORKER_10007 = "[10007] This Worker does not exist on your account. [code: 10007] 404 Not Found";

function cfErr(message: string): CfError {
  const stderr = `┌ Error\n│ ${message}\n└\n`;
  return new CfError(parseCfOutput(stderr), { exitCode: 1, stderr });
}

function deploymentOut(versionId: string) {
  return {
    stdout: JSON.stringify({
      deployments: [{ id: "dep", created_on: "2026-11-19T00:00:00Z", versions: [{ version_id: versionId, percentage: 100 }] }],
    }),
    stderr: "",
    stoppedByWatchdog: false,
  };
}

function makeRunner(run: (args: string[], call: CfCall) => Promise<CfResult>): CfRunner {
  return {
    run: (call) => run(typeof call.args === "function" ? call.args({}) : [...call.args], call),
    start: () => {
      throw new Error("unused");
    },
  };
}

describe("whoChanged", () => {
  it("says who changed a secret, with what and when, as cf's deployments list it", () => {
    expect(
      whoChanged(
        {
          versionId: "7d1e5489",
          deployedAt: at("2026-11-11T18:03:05Z"),
          author: "ben@example.com",
          source: "cf_cli",
          triggeredBy: "secret",
          message: null,
        },
        now,
      ),
    ).toBe("ben@example.com changed a secret with cf, 12h ago");
  });

  it("names a deploy by its message, and the dashboard by name", () => {
    expect(
      whoChanged(
        {
          versionId: "v",
          deployedAt: at("2026-11-09T06:00:00Z"),
          author: "ben@example.com",
          source: "dash",
          triggeredBy: "deployment",
          message: null,
        },
        now,
      ),
    ).toBe("ben@example.com deployed it in the dashboard, 3d ago");
    expect(
      whoChanged(
        {
          versionId: "v",
          deployedAt: at("2026-11-12T05:58:00Z"),
          author: "carter@example.com",
          source: "cf_cli",
          triggeredBy: "deployment",
          message: "everyapp 0.4.0 gateway 0.4.0 (upgrade)",
        },
        now,
      ),
    ).toBe("carter@example.com deployed “everyapp 0.4.0 gateway 0.4.0 (upgrade)” with cf, 2m ago");
  });
});

describe("cfDeploy 10007 propagation retries", () => {
  const base = {
    cwd: "/app",
    workerName: "every-acme-xlens",
    accountId: "acct",
    message: "everyapp 0.4.2 xlens",
    interactive: false,
    attach: false,
    sleep: instant,
  } as const;

  it.each(["partial", "declined"])("never reports a failed %s upload step as successful", async (kind) => {
    const events: unknown[] = [];
    const cf = makeRunner(async (args, call) => {
      if (kind === "partial" && args[0] === "deploy") {
        call.onOutput?.("Uploaded 2 of 8 assets\n");
        throw cfErr("Unable to upload");
      }
      return deploymentOut("unchanged");
    });
    await expect(cfDeploy({
      ...base, cf, cliCf: true,
      out: { verbose: false, exitCode: 0, emit: (event) => events.push(event) },
    })).rejects.toThrow();
    const step = kind === "partial" ? "upload.files" : "upload.verify";
    expect(events.at(-1)).toMatchObject({ type: "step", step, status: "fail" });
    expect(events).not.toContainEqual(expect.objectContaining({ step, status: "ok" }));
  });

  it("retries a brand-new Worker when cf hits 10007 on post-upload steps", async () => {
    let deploys = 0;
    const progress: string[] = [];
    const recorded: Array<[string, boolean]> = [];
    const cf = makeRunner(async (args) => {
      if (args[0] === "workers") {
        if (deploys < 2) throw cfErr(WORKER_10007);
        return deploymentOut("v-1");
      }
      deploys += 1;
      if (deploys === 1) throw cfErr(WORKER_10007);
      return { stdout: "", stderr: "", stoppedByWatchdog: false };
    });

    const result = await cfDeploy({
      ...base,
      cf,
      step: "app.upload",
      out: { verbose: false, exitCode: 0, emit: (e) => e.type === "progress" && e.message && progress.push(e.message) },
      onUploaded: async (id, finished) => void recorded.push([id, finished]),
    });

    expect(result.versionId).toBe("v-1");
    expect(deploys).toBe(2);
    expect(progress).toEqual([]);
    expect(recorded).toEqual([["v-1", true]]);
  });

  it("waits for a newly uploaded Worker's deployment to appear after cf exits 0", async () => {
    let lists = 0;
    const cf = makeRunner(async (args) => {
      if (args[0] === "workers") {
        lists += 1;
        if (lists <= 2) throw cfErr(WORKER_10007);
        return deploymentOut("v-settled");
      }
      return { stdout: "", stderr: "", stoppedByWatchdog: false };
    });

    const result = await cfDeploy({ ...base, cf });
    expect(result.versionId).toBe("v-settled");
    expect(lists).toBe(3);
  });

  it("still records a version that landed when every 10007 retry fails", async () => {
    let deploys = 0;
    let recoveryLists = 0;
    const recorded: Array<[string, boolean]> = [];
    const cf = makeRunner(async (args) => {
      if (args[0] === "workers") {
        if (deploys === 0) throw cfErr(WORKER_10007);
        recoveryLists += 1;
        if (recoveryLists === 1) throw cfErr(WORKER_10007);
        return deploymentOut("v-landed");
      }
      deploys += 1;
      throw cfErr(WORKER_10007);
    });

    await expect(
      cfDeploy({ ...base, cf, onUploaded: async (id, finished) => void recorded.push([id, finished]) }),
    ).rejects.toMatchObject({ kind: "not_found", apiCodes: expect.arrayContaining([10007]) });
    expect(deploys).toBe(3);
    expect(recorded).toEqual([["v-landed", false]]);
  });

  describe("a traffic split made outside everyapp", () => {
    const SPLIT =
      "Deploying will replace the active traffic split (v-a (90%), v-b (10%)) and send 100% of traffic to the new version. A non-interactive deploy requires explicit approval.\nDeploy cancelled. The active traffic split is unchanged.";
    const splitRunner = (modes: string[]): CfRunner => ({
      run: async (call) => {
        const args = typeof call.args === "function" ? call.args({}) : [...call.args];
        if (args[0] === "workers") return deploymentOut(modes.includes("interactive") ? "v-new" : "v-a");
        modes.push(call.mode);
        if (call.mode !== "interactive") {
          throw new CfError(parseCfOutput(SPLIT), { exitCode: 1, stderr: SPLIT });
        }
        return { stdout: "", stderr: "", stoppedByWatchdog: false };
      },
      start: () => {
        throw new Error("unused");
      },
    });

    it("stops unattended with a rerun in a terminal, before anything uploads", async () => {
      const modes: string[] = [];
      await expect(cfDeploy({ ...base, cf: splitRunner(modes) })).rejects.toMatchObject({
        action: "rerun_interactive",
        message: expect.stringContaining("split between versions"),
        data: { needsTerminal: true },
      });
      expect(modes).toEqual(["text"]);
    });

    it("runs cf again attached at a terminal, so a person answers its question", async () => {
      const modes: string[] = [];
      const result = await cfDeploy({ ...base, interactive: true, cf: splitRunner(modes) });
      expect(modes).toEqual(["text", "interactive"]);
      expect(result.versionId).toBe("v-new");
    });
  });

  it("does not retry 10007 on an existing Worker or non-10007 not_found errors", async () => {
    let existingCalls = 0;
    const existingCf = makeRunner(async (args) => {
      if (args[0] === "workers") return deploymentOut("v-old");
      existingCalls += 1;
      throw cfErr(WORKER_10007);
    });
    await expect(cfDeploy({ ...base, cf: existingCf })).rejects.toMatchObject({ kind: "not_found" });
    expect(existingCalls).toBe(1);

    let d1Calls = 0;
    const missingD1Cf = makeRunner(async (args) => {
      if (args[0] === "workers") throw cfErr(WORKER_10007);
      d1Calls += 1;
      throw cfErr('Database "every-acme-xlens" not found [code: 7404]');
    });
    await expect(cfDeploy({ ...base, cf: missingD1Cf })).rejects.toMatchObject({ kind: "not_found", apiCodes: [7404] });
    expect(d1Calls).toBe(1);
  });
});
