import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  everyAppAuxiliaryWorker,
  everyAppWorker,
  resourceSentinel,
  sentinelDeployTarget,
} from "@every-app/sdk/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definedWorkflows } from "@every-app/perimeter/install";
import { installWorkerConfig, type InstallTarget } from "@every-app/perimeter/install";
import {
  appPolicyProblems,
  helperPolicyProblems,
  prepareAppBuildOutput,
} from "./policy";

const PUBLIC_KEY =
  "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END PUBLIC KEY-----";

const INPUTS: InstallTarget = {
  workerName: "every-acme-todo",
  organizationId: "org-1",
  accountId: "0123456789abcdef0123456789abcd01",
  gatewayUrl: "https://apps.example.com",
  identityPublicKeys: [PUBLIC_KEY],
  resources: {
    d1: { DB: { name: "every-acme-todo", id: "11111111-2222-4333-8444-555555555555" } },
    kv: { KV: { id: "0123456789abcdef0123456789abcdef" } },
  },
};

const MANIFEST = {
  id: "todo",
  resources: {
    d1: ["DB"],
    kv: ["KV"],
    durableObjects: [{ name: "USER_SYNC", className: "UserSyncDO" }],
    workflows: [{ name: "RANK_CHECK", className: "RankCheckWorkflow" }],
  },
} as const;

let appDir: string;

/**
 * The worker.config.json `cf build` writes for an app, installed for
 * INPUTS: everyAppWorker()'s production definition, with the bundle
 * manifest instead of the entrypoint.
 */
async function builtConfig(): Promise<Record<string, any>> {
  const { entrypoint: _entrypoint, ...worker } = everyAppWorker({
    manifest: MANIFEST,
    entrypoint: "./src/entry.worker.ts",
    ctx: { mode: "production" },
    root: appDir,
  });
  return installWorkerConfig(
    {
      ...structuredClone(worker),
      manifest: { type: "partial", mainModule: "index.js", modules: {} },
    },
    INPUTS,
  );
}

function writeOutput(config: object, mode = "production", version: "v0" | "v1" = "v1"): void {
  const dir = path.join(appDir, ".cloudflare/output", version);
  fs.mkdirSync(path.join(dir, "workers/default/bundle/assets"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ buildContext: { isPreview: false, mode } }),
  );
  fs.writeFileSync(
    path.join(dir, "workers/default/worker.config.json"),
    JSON.stringify(config),
  );
  fs.writeFileSync(path.join(dir, "workers/default/bundle/index.js"), "");
  fs.writeFileSync(path.join(dir, "workers/default/bundle/index.js.map"), "{}");
  fs.writeFileSync(path.join(dir, "workers/default/bundle/assets/a.js.map"), "{}");
}

beforeEach(() => {
  appDir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-policy-"));
  // The production build, as `everyapp deploy` runs it.
  vi.stubEnv("EVERYAPP_BUILD", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(appDir, { recursive: true, force: true });
});

describe("appPolicyProblems", () => {
  it("accepts what everyAppWorker() builds for production", async () => {
    expect(appPolicyProblems(await builtConfig(), INPUTS)).toEqual([]);
  });

  it("accepts cron schedules", async () => {
    const config = await builtConfig();
    config["triggers"] = [{ type: "scheduled", schedule: "17 */6 * * *" }];
    expect(appPolicyProblems(config, INPUTS)).toEqual([]);
  });

  it.each([
    ["another name", (c: any) => (c.name = "every-other-todo"), /its name is "every-other-todo"/],
    ["workers.dev", (c: any) => (c.workersDev = true), /workersDev/],
    ["preview URLs", (c: any) => delete c.previewUrls, /previewUrls/],
    ["its own domain", (c: any) => (c.domains = ["todo.example.com"]), /declares domains/],
    [
      "a route",
      (c: any) => (c.triggers = [{ type: "fetch", pattern: "todo.example.com/*" }]),
      /declares routes/,
    ],
    [
      "another app's queue consumer",
      (c: any) => (c.triggers = [{ type: "queue", name: "every-acme-billing--jobs" }]),
      /it consumes queue "every-acme-billing--jobs", but an app consumes only its own queues/,
    ],
    [
      "an email trigger",
      (c: any) => (c.triggers = [{ type: "email", addresses: ["*@example.com"] }]),
      /declares a trigger of type "email"/,
    ],
    ["dev mode", (c: any) => (c.env.EVERYAPP_DEV = { type: "text", value: "1" }), /EVERYAPP_DEV/],
    [
      "no identity keys",
      (c: any) => delete c.env.EVERYAPP_IDENTITY_PUBLIC_KEYS,
      /EVERYAPP_IDENTITY_PUBLIC_KEYS isn't built in/,
    ],
    [
      "no audience",
      (c: any) => delete c.env.EVERYAPP_AUDIENCE,
      /EVERYAPP_AUDIENCE isn't the Worker's name \("every-acme-todo"\)/,
    ],
    [
      "another Worker's audience",
      (c: any) => (c.env.EVERYAPP_AUDIENCE = { type: "text", value: "every-beta-todo" }),
      /EVERYAPP_AUDIENCE isn't the Worker's name/,
    ],
    [
      "another Worker",
      (c: any) => (c.env.BILLING = { type: "worker", worker: "billing-api" }),
      /BILLING binds Worker "billing-api"/,
    ],
    [
      "the gateway's default entrypoint",
      (c: any) => delete c.env.EVERY_APP_GATEWAY.exportName,
      /EVERY_APP_GATEWAY binds Worker/,
    ],
    [
      "another Worker's Durable Object",
      (c: any) => (c.env.USER_SYNC.worker = "every-other-todo"),
      /USER_SYNC binds another Worker's Durable Object/,
    ],
    [
      "a D1 database it didn't provision",
      (c: any) => (c.env.DB.id = "99999999-2222-4333-8444-555555555555"),
      /DB isn't a D1 database the deploy provisioned/,
    ],
    [
      "a D1 database cf would create",
      (c: any) => delete c.env.DB.id,
      /DB isn't a D1 database/,
    ],
    [
      "a KV namespace it didn't provision",
      (c: any) => (c.env.KV.id = "fedcba9876543210fedcba9876543210"),
      /KV isn't a KV namespace/,
    ],
    [
      "someone else's bucket",
      (c: any) => (c.env.R2 = { type: "r2", name: "company-backups" }),
      /R2 is bucket "company-backups"/,
    ],
    [
      // App `todo-archive`'s bucket, which starts with this app's Worker name.
      "another app's bucket with its name as a prefix",
      (c: any) => (c.env.R2 = { type: "r2", name: "every-acme-todo-archive" }),
      /R2 is bucket "every-acme-todo-archive"/,
    ],
    [
      "another Worker's Workflow",
      (c: any) =>
        (c.env.FLOW = {
          type: "workflow",
          name: "billing-run",
          worker: "billing-api",
          exportName: "Run",
        }),
      /FLOW binds Workflow "billing-run" of Worker "billing-api"/,
    ],
    [
      // App `todo-archive`'s name, though the Worker would define it.
      "a Workflow binding named like another app's",
      (c: any) => (c.env.RANK_CHECK.name = "every-acme-todo-archive--rank-check"),
      /RANK_CHECK binds Workflow "every-acme-todo-archive--rank-check"/,
    ],
    [
      "deleting a Durable Object's data it didn't drop",
      (c: any) => (c.exports.UserSyncDO = { type: "durable-object", state: "deleted" }),
      /UserSyncDO is marked deleted/,
    ],
    [
      "moving a Durable Object's data to another Worker",
      (c: any) =>
        (c.exports.UserSyncDO = {
          type: "durable-object",
          state: "transferred",
          transferredTo: "every-other-todo",
        }),
      /would move its data to Worker "every-other-todo"/,
    ],
    [
      "taking another Worker's Durable Object data",
      (c: any) =>
        (c.exports.Stolen = {
          type: "durable-object",
          state: "expecting-transfer",
          storage: "sqlite",
          transferFrom: "every-other-todo",
        }),
      /Stolen would take the data of Worker "every-other-todo"/,
    ],
    [
      "a Durable Object backed by a container",
      (c: any) =>
        (c.exports.UserSyncDO = {
          type: "durable-object",
          storage: "sqlite",
          container: "every-acme-todo-sandbox",
        }),
      /UserSyncDO is backed by a container, which EveryApp apps can't run/,
    ],
    [
      "a Workflow export not named after it",
      (c: any) => (c.exports.Billing = { type: "workflow", name: "billing" }),
      /Workflow Billing is named "billing"/,
    ],
  ])("refuses %s", async (_case, change, problem) => {
    const config = await builtConfig();
    change(config);
    expect(appPolicyProblems(config, INPUTS).join("\n")).toMatch(problem);
  });

  it.each([
    ["a dispatch namespace", { type: "dispatch-namespace", namespace: "n" }],
    ["a private network", { type: "vpc-service", serviceId: "s1" }],
    ["shared rate-limit counters", { type: "rate-limit", namespace: "4180", simple: { limit: 1, period: 60 } }],
  ])("refuses %s, a binding type apps can't use", async (_case, binding) => {
    const config = await builtConfig();
    config["env"].EXTRA = binding;
    expect(appPolicyProblems(config, INPUTS).join("\n")).toContain(
      `EXTRA is a ${binding.type} binding`,
    );
  });

  it("deletes a Durable Object class only when the deploy dropped it", async () => {
    const config = await builtConfig();
    config["exports"].OldClass = { type: "durable-object", state: "deleted" };
    expect(
      appPolicyProblems(config, { ...INPUTS, deletedDurableObjects: ["OldClass"] }),
    ).toEqual([]);
    expect(appPolicyProblems(config, INPUTS).join("\n")).toMatch(
      /OldClass is marked deleted/,
    );
  });

  it("allows only the Hyperdrive configs the deploy provisioned", async () => {
    const config = await builtConfig();
    config["env"].HYPERDRIVE = { type: "hyperdrive", id: "hd-1" };
    expect(appPolicyProblems(config, INPUTS).join("\n")).toContain(
      "HYPERDRIVE isn't a Hyperdrive config the deploy provisioned",
    );
    expect(
      appPolicyProblems(config, {
        ...INPUTS,
        resources: { ...INPUTS.resources, hyperdrive: { HYPERDRIVE: { id: "hd-1" } } },
      }),
    ).toEqual([]);
  });

  describe("with resources.queues", () => {
    const JOBS = "every-acme-todo--jobs";
    const FAILED = "every-acme-todo--failed-jobs";
    const WITH_QUEUES: InstallTarget = {
      ...INPUTS,
      resources: {
        ...INPUTS.resources,
        queues: {
          JOBS: { name: JOBS, id: "queue-jobs" },
          FAILED_JOBS: { name: FAILED, id: "queue-failed" },
        },
      },
    };

    it("allows a producer to, and a consumer of, the queues the deploy provisioned, with one of them as dead-letter queue", async () => {
      const config = await builtConfig();
      config["env"].JOBS = { type: "queue", name: JOBS };
      config["triggers"] = [
        { type: "scheduled", schedule: "0 6 * * *" },
        { type: "queue", name: JOBS, deadLetterQueue: FAILED, maxBatchSize: 5 },
      ];
      expect(appPolicyProblems(config, WITH_QUEUES)).toEqual([]);
      expect(
        helperPolicyProblems(
          { ...config, name: "every-acme-todo--crawler", env: { JOBS: config["env"].JOBS } },
          "every-acme-todo--crawler",
          WITH_QUEUES,
        ),
      ).toEqual([]);
    });

    it("refuses a producer to a queue the deploy didn't provision, even one named after the app", async () => {
      const config = await builtConfig();
      config["env"].OTHER = { type: "queue", name: "every-acme-billing--jobs" };
      config["env"].MINE = { type: "queue", name: "every-acme-todo--other" };
      const problems = appPolicyProblems(config, WITH_QUEUES).join("\n");
      expect(problems).toContain(
        'OTHER is queue "every-acme-billing--jobs", which isn\'t a queue the deploy provisioned',
      );
      expect(problems).toContain('MINE is queue "every-acme-todo--other"');
    });

    it("refuses a consumer of a queue the deploy didn't provision, and a dead-letter queue that isn't one of the app's", async () => {
      const config = await builtConfig();
      config["triggers"] = [
        { type: "queue", name: "every-acme-billing--jobs" },
        { type: "queue", name: JOBS, deadLetterQueue: "every-acme-billing--dlq" },
      ];
      expect(appPolicyProblems(config, WITH_QUEUES)).toEqual([
        `it consumes queue "every-acme-billing--jobs", which isn't one of the app's queues in resources.queues (${JOBS}, ${FAILED})`,
        `its consumer of queue "${JOBS}" sends failed messages to "every-acme-billing--dlq", which isn't one of the app's queues in resources.queues (${JOBS}, ${FAILED})`,
      ]);
      // A helper is held to the same rule.
      expect(
        helperPolicyProblems(
          { ...config, name: "every-acme-todo--crawler", env: {} },
          "every-acme-todo--crawler",
          WITH_QUEUES,
        ).join("\n"),
      ).toContain('it consumes queue "every-acme-billing--jobs"');
    });
  });

  it("allows buckets named after the app's Worker", async () => {
    const config = await builtConfig();
    config["env"].R2 = { type: "r2", name: "every-acme-todo" };
    config["env"].UPLOADS = { type: "r2", name: "every-acme-todo--uploads" };
    expect(appPolicyProblems(config, INPUTS)).toEqual([]);
  });

  describe("with resources.r2", () => {
    const WITH_R2: InstallTarget = {
      ...INPUTS,
      resources: {
        ...INPUTS.resources,
        r2: {
          R2: { name: "every-acme-todo" },
          MEDIA: { name: "every-acme-todo--media" },
        },
      },
    };

    it("accepts the declared buckets everyAppWorker() binds, on the app and its helpers", async () => {
      const manifest = {
        ...MANIFEST,
        resources: { ...MANIFEST.resources, r2: ["R2", "MEDIA"] },
        workers: [{ name: "api", binding: "API" }],
      } as const;
      const build = (config: Record<string, any>) => {
        const { entrypoint: _entrypoint, ...worker } = config;
        return installWorkerConfig(structuredClone(worker), WITH_R2);
      };
      const app = build(
        everyAppWorker({
          manifest,
          entrypoint: "./src/entry.worker.ts",
          ctx: { mode: "production" },
          root: appDir,
        }),
      );
      const helper = build(
        everyAppAuxiliaryWorker({
          manifest,
          worker: "api",
          entrypoint: "./src/api.ts",
          ctx: { mode: "production" },
          root: appDir,
        }),
      );
      for (const config of [app, helper]) {
        expect(config["env"]).toMatchObject({
          R2: { type: "r2", name: "every-acme-todo" },
          MEDIA: { type: "r2", name: "every-acme-todo--media" },
        });
      }
      const inputs = { ...WITH_R2, helperWorkers: ["every-acme-todo--api"] };
      expect(appPolicyProblems(app, inputs)).toEqual([]);
      expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([]);
    });

    it("takes an older SDK's bucket placeholder in a release's review", () => {
      const manifest = { ...MANIFEST, resources: { ...MANIFEST.resources, r2: ["MEDIA"] } } as const;
      const { entrypoint: _entrypoint, ...config } = everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
        root: appDir,
      }) as Record<string, any>;
      config["env"].MEDIA = { type: "r2", name: resourceSentinel("MEDIA") };
      expect(appPolicyProblems(config, sentinelDeployTarget(manifest))).toEqual([]);
    });

    it("refuses a bucket the manifest doesn't declare, even one named after the Worker", async () => {
      const config = await builtConfig();
      config["env"].UPLOADS = { type: "r2", name: "every-acme-todo--uploads" };
      config["env"].BACKUPS = { type: "r2", name: "company-backups" };
      expect(appPolicyProblems(config, WITH_R2)).toEqual([
        'UPLOADS is bucket "every-acme-todo--uploads", which isn\'t one of the app\'s buckets in resources.r2 (every-acme-todo, every-acme-todo--media)',
        'BACKUPS is bucket "company-backups", which isn\'t one of the app\'s buckets in resources.r2 (every-acme-todo, every-acme-todo--media)',
      ]);
    });

    it("keeps accepting a bucket bound by hand when the manifest declares none", async () => {
      // chef's and OpenSEO's `bindings.r2({ name: worker.name })`.
      const config = await builtConfig();
      config["env"].BUCKET = { type: "r2", name: "every-acme-todo" };
      const none = { ...INPUTS, resources: { ...INPUTS.resources, r2: {} } };
      expect(appPolicyProblems(config, none)).toEqual([]);
      expect(appPolicyProblems(config, INPUTS)).toEqual([]);
    });
  });

  describe("with resources.sendEmail", () => {
    const declared = {
      sendEmail: [{ name: "EMAIL", allowedSenderAddresses: ["noreply@example.com"] }],
    };

    it("accepts the declared binding on the app and its helpers, and refuses every one without the declaration", async () => {
      const config = await builtConfig();
      config["env"].EMAIL = { type: "send-email", allowedSenderAddresses: ["noreply@example.com"] };
      const helper = structuredClone(config);
      helper["name"] = "every-acme-todo--api";
      for (const name of ["EVERYAPP_AUDIENCE", "EVERYAPP_IDENTITY_PUBLIC_KEYS", "EVERYAPP_IDENTITY_ISSUER", "USER_SYNC"]) {
        delete helper["env"][name];
      }
      delete helper["exports"];
      const inputs = { ...INPUTS, helperWorkers: ["every-acme-todo--api"] };
      expect(appPolicyProblems(config, { ...inputs, declared })).toEqual([]);
      expect(helperPolicyProblems(helper, "every-acme-todo--api", { ...inputs, declared })).toEqual([]);

      const undeclared = "EMAIL is a send-email binding that everyapp.config.ts doesn't declare in resources.sendEmail";
      expect(appPolicyProblems(config, inputs)).toEqual([undeclared]);
      expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([undeclared]);
    });
  });
});

describe("with resources.ai", () => {
  const WITH_AI: InstallTarget = { ...INPUTS, declared: { ai: ["AI"] } };

  it("accepts the Workers AI binding everyAppWorker() builds, on the app and its helpers", () => {
    const manifest = {
      ...MANIFEST,
      resources: { ...MANIFEST.resources, ai: ["AI"] },
      workers: [{ name: "api", binding: "API" }],
    } as const;
    const build = (config: Record<string, any>) => {
      const { entrypoint: _entrypoint, ...worker } = config;
      return installWorkerConfig(structuredClone(worker), WITH_AI);
    };
    const app = build(
      everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    const helper = build(
      everyAppAuxiliaryWorker({
        manifest,
        worker: "api",
        entrypoint: "./src/api.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    for (const config of [app, helper]) {
      expect(config["env"]["AI"]).toEqual({ type: "ai" });
    }
    const inputs = { ...WITH_AI, helperWorkers: ["every-acme-todo--api"] };
    expect(appPolicyProblems(app, inputs)).toEqual([]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([]);
    // The same build, with the manifest's declaration gone: cloudflare.config.ts
    // can't add account-wide inference on its own.
    const undeclared = { ...inputs, declared: undefined };
    expect(appPolicyProblems(app, undeclared)).toEqual([
      "AI is a Workers AI binding, which everyapp.config.ts doesn't declare; list it in resources.ai",
    ]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", undeclared)).toEqual([
      "AI is a Workers AI binding, which everyapp.config.ts doesn't declare; list it in resources.ai",
    ]);
  });

  it("refuses Workers AI the manifest doesn't declare", async () => {
    const config = await builtConfig();
    config["env"].EXTRA = { type: "ai" };
    expect(appPolicyProblems(config, INPUTS)).toEqual([
      "EXTRA is a Workers AI binding, which everyapp.config.ts doesn't declare; list it in resources.ai",
    ]);
    expect(appPolicyProblems(config, { ...INPUTS, declared: { ai: [] } })).toEqual([
      "EXTRA is a Workers AI binding, which everyapp.config.ts doesn't declare; list it in resources.ai",
    ]);
  });

  it("refuses Workers AI under a name resources.ai doesn't list", async () => {
    const config = await builtConfig();
    config["env"].AI = { type: "ai" };
    config["env"].MORE_AI = { type: "ai" };
    expect(appPolicyProblems(config, WITH_AI)).toEqual([
      "MORE_AI is a Workers AI binding, which isn't one of the app's in resources.ai (AI)",
    ]);
  });
});

describe("with resources.secretsStore", () => {
  const STORE = "0123456789abcdef0123456789abcd99";
  const WITH_SECRET: InstallTarget = {
    ...INPUTS,
    resources: {
      ...INPUTS.resources,
      secretsStore: { STRIPE_KEY: { storeId: STORE, secretName: "every-acme-todo--stripe-key" } },
    },
    declared: { secretsStore: [{ name: "STRIPE_KEY" }] },
  };

  it("accepts the secret everyAppWorker() builds, installed, on the app and its helpers", () => {
    const manifest = {
      ...MANIFEST,
      resources: { ...MANIFEST.resources, secretsStore: [{ name: "STRIPE_KEY" }] },
      workers: [{ name: "api", binding: "API" }],
    } as const;
    const build = (config: Record<string, any>) => {
      const { entrypoint: _entrypoint, ...worker } = config;
      return installWorkerConfig(structuredClone(worker), WITH_SECRET);
    };
    const app = build(
      everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    const helper = build(
      everyAppAuxiliaryWorker({
        manifest,
        worker: "api",
        entrypoint: "./src/api.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    for (const config of [app, helper]) {
      expect(config["env"]["STRIPE_KEY"]).toEqual({
        type: "secrets-store-secret",
        storeId: STORE,
        secretName: "every-acme-todo--stripe-key",
      });
    }
    const inputs = { ...WITH_SECRET, helperWorkers: ["every-acme-todo--api"] };
    expect(appPolicyProblems(app, inputs)).toEqual([]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([]);
  });

  it.each([
    ["another store", { storeId: "ffffffffffffffffffffffffffffffff", secretName: "every-acme-todo--stripe-key" }],
    ["another secret in the store", { storeId: STORE, secretName: "every-acme-billing--stripe-key" }],
  ])("refuses the binding to %s", async (_case, target) => {
    const config = await builtConfig();
    config["env"].STRIPE_KEY = { type: "secrets-store-secret", ...target };
    expect(appPolicyProblems(config, WITH_SECRET)).toEqual([
      `STRIPE_KEY is Secrets Store secret "${target.secretName}" in store "${target.storeId}", which isn't the one the deploy provisioned for a binding in resources.secretsStore`,
    ]);
  });

  it("refuses the provisioned secret under a name resources.secretsStore doesn't declare", async () => {
    const config = await builtConfig();
    config["env"].STOLEN = {
      type: "secrets-store-secret",
      storeId: STORE,
      secretName: "every-acme-todo--stripe-key",
    };
    expect(appPolicyProblems(config, WITH_SECRET)).toEqual([
      `STOLEN is Secrets Store secret "every-acme-todo--stripe-key" in store "${STORE}", which isn't the one the deploy provisioned for a binding in resources.secretsStore`,
    ]);
  });

  it("refuses any secret when the manifest declares none", async () => {
    const config = await builtConfig();
    config["env"].EXTRA = { type: "secrets-store-secret", storeId: "s", secretName: "x" };
    expect(appPolicyProblems(config, INPUTS)).toEqual([
      'EXTRA is Secrets Store secret "x" in store "s", which isn\'t the one the deploy provisioned for a binding in resources.secretsStore',
    ]);
  });
});

describe("prepareAppBuildOutput", () => {
  it("lists every source map for upload and keeps the config valid", async () => {
    writeOutput(await builtConfig());

    // The Workflows cf will create or update for the Worker.
    expect(definedWorkflows(await builtConfig(), INPUTS.workerName)).toEqual([
      "every-acme-todo--rank-check",
    ]);
    await prepareAppBuildOutput({ cwd: appDir, inputs: INPUTS });

    const written = JSON.parse(
      fs.readFileSync(
        path.join(appDir, ".cloudflare/output/v1/workers/default/worker.config.json"),
        "utf8",
      ),
    );
    expect(written.manifest.modules).toEqual({
      "assets/a.js.map": { type: "sourcemap" },
      "index.js.map": { type: "sourcemap" },
    });
  });

  it("reads and writes back a cf beta's Build Output (v0) where it is", async () => {
    // An app pinning a cf beta builds v0, and deploys with that cf.
    writeOutput(await builtConfig(), "production", "v0");
    await prepareAppBuildOutput({ cwd: appDir, inputs: INPUTS });

    expect(fs.readdirSync(path.join(appDir, ".cloudflare/output"))).toEqual(["v0"]);
    const written = JSON.parse(
      fs.readFileSync(
        path.join(appDir, ".cloudflare/output/v0/workers/default/worker.config.json"),
        "utf8",
      ),
    );
    expect(written.manifest.modules).toEqual({
      "assets/a.js.map": { type: "sourcemap" },
      "index.js.map": { type: "sourcemap" },
    });
  });

  it("refuses with every problem at once", async () => {
    const config = await builtConfig();
    config["workersDev"] = true;
    config["env"].EVERYAPP_DEV = { type: "text", value: "1" };
    writeOutput(config);

    await expect(
      prepareAppBuildOutput({ cwd: appDir, inputs: INPUTS }),
    ).rejects.toMatchObject({
      code: "APP_POLICY",
      message: expect.stringMatching(/workersDev[\s\S]*EVERYAPP_DEV/),
    });
  });

  it("refuses a development build", async () => {
    writeOutput(await builtConfig(), "development");
    await expect(
      prepareAppBuildOutput({ cwd: appDir, inputs: INPUTS }),
    ).rejects.toThrow(/isn't a production build/);
  });
});

describe("helper Workers", () => {
  const SEO = {
    id: "todo",
    resources: {
      d1: ["DB"],
      kv: ["KV"],
      durableObjects: [
        { name: "SCRATCHPAD", className: "Scratchpad", worker: "audit" },
      ],
      workflows: [
        { name: "SITE_AUDIT", className: "SiteAuditWorkflow", worker: "audit" },
      ],
    },
    workers: [{ name: "audit", binding: "AUDIT_ENGINE" }],
  } as const;
  const HELPER = "every-acme-todo--audit";
  const WITH_HELPER = { ...INPUTS, helperWorkers: [HELPER] };

  async function builtPair() {
    const options = { manifest: SEO, ctx: { mode: "production" }, root: appDir } as const;
    const { entrypoint: _app, ...app } = everyAppWorker({
      ...options,
      entrypoint: "./src/entry.worker.ts",
    });
    const { entrypoint: _helper, ...helper } = everyAppAuxiliaryWorker({
      ...options,
      worker: "audit",
      entrypoint: "./src/audit.ts",
    });
    const bundle = { type: "partial", mainModule: "index.js", modules: {} };
    const installed = (config: object): Record<string, any> =>
      installWorkerConfig({ ...structuredClone(config), manifest: bundle }, WITH_HELPER);
    return { app: installed(app), helper: installed(helper) };
  }

  function writeHelper(config: object, directory = HELPER): void {
    const dir = path.join(appDir, ".cloudflare/output/v1/workers", directory);
    fs.mkdirSync(path.join(dir, "bundle"), { recursive: true });
    fs.writeFileSync(path.join(dir, "worker.config.json"), JSON.stringify(config));
    fs.writeFileSync(path.join(dir, "bundle/index.js"), "");
  }

  it("lets the app bind its helper and the classes the helper defines", async () => {
    const { app, helper } = await builtPair();
    expect(appPolicyProblems(app, WITH_HELPER)).toEqual([]);
    expect(helperPolicyProblems(helper, HELPER, WITH_HELPER)).toEqual([]);
  });

  it.each([
    ["a public helper", (c: any) => (c.workersDev = true), /workersDev/],
    ["a helper with unsafe config", (c: any) => (c.unsafe = {}), /unsafe/],
    [
      "a helper that binds the app's Worker",
      (c: any) => (c.env.APP = { type: "worker", worker: "every-acme-todo" }),
      /APP binds Worker "every-acme-todo"/,
    ],
    [
      "a helper that binds another app's Durable Object",
      (c: any) =>
        (c.env.SCRATCHPAD.worker = "every-acme-todo-archive--audit"),
      /SCRATCHPAD binds another Worker's Durable Object/,
    ],
    [
      "a helper's Workflow named for another app",
      (c: any) => (c.exports.SiteAuditWorkflow.name = "every-acme-other--x"),
      /Workflow SiteAuditWorkflow is named "every-acme-other--x"/,
    ],
  ])("refuses %s", async (_case, change, problem) => {
    const { helper } = await builtPair();
    change(helper);
    expect(helperPolicyProblems(helper, HELPER, WITH_HELPER).join("\n")).toMatch(
      problem,
    );
  });

  it("checks every Worker in the build, and that each declared helper is there", async () => {
    const { app, helper } = await builtPair();
    writeOutput(app);
    writeHelper(helper);
    // Each Worker's Workflows: cf creates a helper's as it deploys that helper.
    expect(definedWorkflows(app, INPUTS.workerName)).toEqual([]);
    expect(definedWorkflows(helper, HELPER)).toEqual(["every-acme-todo--site-audit"]);
    await prepareAppBuildOutput({ cwd: appDir, inputs: WITH_HELPER });

    writeHelper({ ...helper, name: "every-acme-todo--crawler" }, "crawler");
    await expect(
      prepareAppBuildOutput({ cwd: appDir, inputs: WITH_HELPER }),
    ).rejects.toThrow(/Worker "every-acme-todo--crawler" that everyapp.config.ts doesn't declare/);

    fs.rmSync(path.join(appDir, ".cloudflare/output/v1/workers"), { recursive: true });
    writeOutput(app);
    await expect(
      prepareAppBuildOutput({ cwd: appDir, inputs: WITH_HELPER }),
    ).rejects.toThrow(/has no Worker every-acme-todo--audit/);
  });
});

describe("with resources.browser", () => {
  const WITH_BROWSER: InstallTarget = { ...INPUTS, declared: { browser: ["BROWSER"] } };

  it("accepts the Browser Rendering binding everyAppWorker() builds, on the app and its helpers", () => {
    const manifest = {
      ...MANIFEST,
      resources: { ...MANIFEST.resources, browser: ["BROWSER"] },
      workers: [{ name: "api", binding: "API" }],
    } as const;
    const build = (config: Record<string, any>) => {
      const { entrypoint: _entrypoint, ...worker } = config;
      return installWorkerConfig(structuredClone(worker), WITH_BROWSER);
    };
    const app = build(
      everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    const helper = build(
      everyAppAuxiliaryWorker({
        manifest,
        worker: "api",
        entrypoint: "./src/api.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    for (const config of [app, helper]) {
      expect(config["env"]["BROWSER"]).toEqual({ type: "browser" });
    }
    const inputs = { ...WITH_BROWSER, helperWorkers: ["every-acme-todo--api"] };
    expect(appPolicyProblems(app, inputs)).toEqual([]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([]);
    // The same build, with the manifest's declaration gone: cloudflare.config.ts
    // can't add account-wide browser time on its own.
    const undeclared = { ...inputs, declared: undefined };
    const problem =
      "BROWSER is a Browser Rendering binding, which everyapp.config.ts doesn't declare; list it in resources.browser";
    expect(appPolicyProblems(app, undeclared)).toEqual([problem]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", undeclared)).toEqual([problem]);
  });

  it("refuses Browser Rendering the manifest doesn't declare", async () => {
    const config = await builtConfig();
    config["env"].EXTRA = { type: "browser" };
    const problem =
      "EXTRA is a Browser Rendering binding, which everyapp.config.ts doesn't declare; list it in resources.browser";
    expect(appPolicyProblems(config, INPUTS)).toEqual([problem]);
    expect(appPolicyProblems(config, { ...INPUTS, declared: { browser: [] } })).toEqual([problem]);
  });

  it("refuses Browser Rendering under a name resources.browser doesn't list", async () => {
    const config = await builtConfig();
    config["env"].BROWSER = { type: "browser" };
    config["env"].MORE_BROWSER = { type: "browser" };
    expect(appPolicyProblems(config, WITH_BROWSER)).toEqual([
      "MORE_BROWSER is a Browser Rendering binding, which isn't one of the app's in resources.browser (BROWSER)",
    ]);
  });
});

describe("with resources.images", () => {
  const WITH_IMAGES: InstallTarget = { ...INPUTS, declared: { images: ["IMAGES"] } };

  it("accepts the Images binding everyAppWorker() builds, on the app and its helpers", () => {
    const manifest = {
      ...MANIFEST,
      resources: { ...MANIFEST.resources, images: ["IMAGES"] },
      workers: [{ name: "api", binding: "API" }],
    } as const;
    const build = (config: Record<string, any>) => {
      const { entrypoint: _entrypoint, ...worker } = config;
      return installWorkerConfig(structuredClone(worker), WITH_IMAGES);
    };
    const app = build(
      everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    const helper = build(
      everyAppAuxiliaryWorker({
        manifest,
        worker: "api",
        entrypoint: "./src/api.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    for (const config of [app, helper]) {
      expect(config["env"]["IMAGES"]).toEqual({ type: "images" });
    }
    const inputs = { ...WITH_IMAGES, helperWorkers: ["every-acme-todo--api"] };
    expect(appPolicyProblems(app, inputs)).toEqual([]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([]);
    // The same build, with the manifest's declaration gone: cloudflare.config.ts
    // can't add Images transformations on its own.
    const undeclared = { ...inputs, declared: undefined };
    const problem =
      "IMAGES is an Images binding, which everyapp.config.ts doesn't declare; list it in resources.images";
    expect(appPolicyProblems(app, undeclared)).toEqual([problem]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", undeclared)).toEqual([problem]);
  });

  it("refuses Images the manifest doesn't declare", async () => {
    const config = await builtConfig();
    config["env"].EXTRA = { type: "images" };
    const problem =
      "EXTRA is an Images binding, which everyapp.config.ts doesn't declare; list it in resources.images";
    expect(appPolicyProblems(config, INPUTS)).toEqual([problem]);
    expect(appPolicyProblems(config, { ...INPUTS, declared: { images: [] } })).toEqual([problem]);
  });

  it("refuses Images under a name resources.images doesn't list", async () => {
    const config = await builtConfig();
    config["env"].IMAGES = { type: "images" };
    config["env"].MORE_IMAGES = { type: "images" };
    expect(appPolicyProblems(config, WITH_IMAGES)).toEqual([
      "MORE_IMAGES is an Images binding, which isn't one of the app's in resources.images (IMAGES)",
    ]);
  });
});

describe("with resources.analyticsEngine", () => {
  const DECLARED = [{ name: "EVENTS" }, { name: "AUDIT", dataset: "audit_log" }];
  const WITH_DATASETS: InstallTarget = {
    ...INPUTS,
    declared: { analyticsEngine: DECLARED },
  };

  it("accepts the datasets everyAppWorker() builds once installed, on the app and its helpers", () => {
    const manifest = {
      ...MANIFEST,
      resources: { ...MANIFEST.resources, analyticsEngine: DECLARED },
      workers: [{ name: "api", binding: "API" }],
    } as const;
    const build = (config: Record<string, any>) => {
      const { entrypoint: _entrypoint, ...worker } = config;
      return installWorkerConfig(structuredClone(worker), WITH_DATASETS);
    };
    const app = build(
      everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    const helper = build(
      everyAppAuxiliaryWorker({
        manifest,
        worker: "api",
        entrypoint: "./src/api.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    for (const config of [app, helper]) {
      // The install rewrote the placeholder Worker name in the default dataset.
      expect(config["env"]["EVENTS"]).toEqual({
        type: "analytics-engine-dataset",
        name: "every-acme-todo--events",
      });
      expect(config["env"]["AUDIT"]).toEqual({
        type: "analytics-engine-dataset",
        name: "audit_log",
      });
    }
    const inputs = { ...WITH_DATASETS, helperWorkers: ["every-acme-todo--api"] };
    expect(appPolicyProblems(app, inputs)).toEqual([]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([]);
    const undeclared = { ...inputs, declared: undefined };
    expect(appPolicyProblems(app, undeclared)).toEqual([
      "EVENTS is an Analytics Engine binding, which everyapp.config.ts doesn't declare; list it in resources.analyticsEngine",
      "AUDIT is an Analytics Engine binding, which everyapp.config.ts doesn't declare; list it in resources.analyticsEngine",
    ]);
  });

  it("checks the release build's datasets against the placeholder Worker name", async () => {
    const config = await builtConfig();
    const { entrypoint: _entrypoint, ...sentinelBuild } = everyAppWorker({
      manifest: { id: "todo", resources: { analyticsEngine: [{ name: "EVENTS" }] } },
      entrypoint: "./src/entry.worker.ts",
      ctx: { mode: "production" },
      root: appDir,
    });
    config["env"].EVENTS = (sentinelBuild["env"] as Record<string, unknown>)["EVENTS"];
    expect(
      appPolicyProblems(
        { ...config, name: "every-hosted--sentinel" },
        { ...INPUTS, workerName: "every-hosted--sentinel", declared: { analyticsEngine: [{ name: "EVENTS" }] } },
      ).filter((problem) => problem.includes("EVENTS")),
    ).toEqual([]);
  });

  it("refuses a dataset the manifest doesn't declare", async () => {
    const config = await builtConfig();
    config["env"].EXTRA = { type: "analytics-engine-dataset", name: "every-acme-todo--extra" };
    const problem =
      "EXTRA is an Analytics Engine binding, which everyapp.config.ts doesn't declare; list it in resources.analyticsEngine";
    expect(appPolicyProblems(config, INPUTS)).toEqual([problem]);
    expect(appPolicyProblems(config, { ...INPUTS, declared: { analyticsEngine: [] } })).toEqual([problem]);
  });

  it("refuses one under a name resources.analyticsEngine doesn't list", async () => {
    const config = await builtConfig();
    config["env"].EVENTS = { type: "analytics-engine-dataset", name: "every-acme-todo--events" };
    config["env"].MORE = { type: "analytics-engine-dataset", name: "every-acme-todo--more" };
    expect(appPolicyProblems(config, WITH_DATASETS)).toEqual([
      "MORE is an Analytics Engine binding, which isn't one of the app's in resources.analyticsEngine (EVENTS, AUDIT)",
    ]);
  });

  it("refuses a named dataset that takes another app's name, and allows the app's own", async () => {
    const config = await builtConfig();
    config["env"].EVENTS = { type: "analytics-engine-dataset", name: "every-other-shop--events" };
    expect(
      appPolicyProblems(config, {
        ...INPUTS,
        declared: { analyticsEngine: [{ name: "EVENTS", dataset: "every-other-shop--events" }] },
      }),
    ).toEqual([
      'EVENTS writes to dataset "every-other-shop--events", which is named like another app\'s; a dataset resources.analyticsEngine names starts with "every-" only as every-acme-todo--<name>',
    ]);
    config["env"].EVENTS = { type: "analytics-engine-dataset", name: "every-acme-todo--clicks" };
    expect(
      appPolicyProblems(config, {
        ...INPUTS,
        declared: { analyticsEngine: [{ name: "EVENTS", dataset: "every-acme-todo--clicks" }] },
      }),
    ).toEqual([]);
  });

  it("refuses a declared binding pointed at another dataset: another app's, or a name other than the declared one", async () => {
    const config = await builtConfig();
    config["env"].EVENTS = { type: "analytics-engine-dataset", name: "every-other-shop--events" };
    config["env"].AUDIT = { type: "analytics-engine-dataset", name: "every-acme-todo--audit" };
    expect(appPolicyProblems(config, WITH_DATASETS)).toEqual([
      'EVENTS writes to dataset "every-other-shop--events", not "every-acme-todo--events", which resources.analyticsEngine declares',
      'AUDIT writes to dataset "every-acme-todo--audit", not "audit_log", which resources.analyticsEngine declares',
    ]);
  });
});

describe("with resources.artifacts", () => {
  const DECLARED = [{ name: "MEMORY" }, { name: "AGENT_FILES" }];
  const WITH_ARTIFACTS: InstallTarget = {
    ...INPUTS,
    declared: { artifacts: DECLARED },
  };

  it("accepts the namespaces everyAppWorker() builds once installed, on the app and its helpers", () => {
    const manifest = {
      ...MANIFEST,
      resources: { ...MANIFEST.resources, artifacts: DECLARED },
      workers: [{ name: "api", binding: "API" }],
    } as const;
    const build = (config: Record<string, any>) => {
      const { entrypoint: _entrypoint, ...worker } = config;
      return installWorkerConfig(structuredClone(worker), WITH_ARTIFACTS);
    };
    const app = build(
      everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    const helper = build(
      everyAppAuxiliaryWorker({
        manifest,
        worker: "api",
        entrypoint: "./src/api.ts",
        ctx: { mode: "production" },
        root: appDir,
      }),
    );
    for (const config of [app, helper]) {
      // The install rewrote the placeholder Worker name in each namespace.
      expect(config["env"]["MEMORY"]).toEqual({ type: "artifacts", namespace: "every-acme-todo--memory" });
      expect(config["env"]["AGENT_FILES"]).toEqual({
        type: "artifacts",
        namespace: "every-acme-todo--agent-files",
      });
    }
    const inputs = { ...WITH_ARTIFACTS, helperWorkers: ["every-acme-todo--api"] };
    expect(appPolicyProblems(app, inputs)).toEqual([]);
    expect(helperPolicyProblems(helper, "every-acme-todo--api", inputs)).toEqual([]);
    expect(appPolicyProblems(app, { ...inputs, declared: undefined })).toEqual([
      "MEMORY is an Artifacts binding, which everyapp.config.ts doesn't declare; list it in resources.artifacts",
      "AGENT_FILES is an Artifacts binding, which everyapp.config.ts doesn't declare; list it in resources.artifacts",
    ]);
  });

  it("refuses a binding the manifest doesn't declare, or one under a name it doesn't list", async () => {
    const config = await builtConfig();
    config["env"].EXTRA = { type: "artifacts", namespace: "every-acme-todo--extra" };
    expect(appPolicyProblems(config, INPUTS)).toEqual([
      "EXTRA is an Artifacts binding, which everyapp.config.ts doesn't declare; list it in resources.artifacts",
    ]);
    expect(appPolicyProblems(config, WITH_ARTIFACTS)).toEqual([
      "EXTRA is an Artifacts binding, which isn't one of the app's in resources.artifacts (MEMORY, AGENT_FILES)",
    ]);
  });

  it("pins a declared binding to the namespace named after the Worker", async () => {
    const config = await builtConfig();
    for (const namespace of [
      // Another app's namespace, by its Worker's name.
      "every-other-shop--memory",
      // The app's own prefix, but another binding's namespace.
      "every-acme-todo--agent-files",
      // Named after the Worker with no binding, or nothing at all.
      "every-acme-todo",
      "",
    ]) {
      config["env"].MEMORY = { type: "artifacts", namespace };
      expect(appPolicyProblems(config, WITH_ARTIFACTS)).toEqual([
        `MEMORY is Artifacts namespace "${namespace}"; an app's namespace is named after its Worker (every-acme-todo--memory)`,
      ]);
    }
    config["env"].MEMORY = { type: "artifacts" };
    expect(appPolicyProblems(config, WITH_ARTIFACTS)).toEqual([
      `MEMORY is Artifacts namespace ""; an app's namespace is named after its Worker (every-acme-todo--memory)`,
    ]);
  });

  it("checks the release build's namespaces against the placeholder Worker name", async () => {
    const config = await builtConfig();
    const { entrypoint: _entrypoint, ...sentinelBuild } = everyAppWorker({
      manifest: { id: "todo", resources: { artifacts: [{ name: "MEMORY" }] } },
      entrypoint: "./src/entry.worker.ts",
      ctx: { mode: "production" },
      root: appDir,
    });
    config["env"].MEMORY = (sentinelBuild["env"] as Record<string, unknown>)["MEMORY"];
    expect(
      appPolicyProblems(
        { ...config, name: "every-hosted--sentinel" },
        { ...INPUTS, workerName: "every-hosted--sentinel", declared: { artifacts: [{ name: "MEMORY" }] } },
      ).filter((problem) => problem.includes("MEMORY")),
    ).toEqual([]);
  });
});
