import { describe, expect, it, vi } from "vitest";
import { everyAppWorker } from "@every-app/sdk/cloudflare";
import { BUILD_SENTINEL } from "@every-app/sdk/cloudflare/sentinel";
import {
  appPolicyProblems,
  installWorkerConfig,
  validateWorkerBuildOutput,
  type BuiltWorkerConfig,
  type InstallTarget,
} from "@every-app/perimeter/install";
import type { Manifest } from "@every-app/perimeter/manifest";
import { selfHostedMetadata } from "./self-hosted-metadata";
import {
  bindingMismatches,
  buildUserWorkerMetadata,
  bundleProblems,
  type DeployTarget,
} from "./metadata";

const LIMITS = { cpuMs: 5_000, subrequests: 200, durableObjectClasses: 2 };
const MANIFEST = {
  id: "notes",
  resources: { durableObjects: [{ name: "SYNC", className: "SyncDO" }] },
};
const WORKER = {
  name: BUILD_SENTINEL.workerName,
  compatibilityDate: "2026-06-01",
  compatibilityFlags: ["nodejs_compat"],
  workersDev: false,
  previewUrls: false,
  env: {
    EVERYAPP_APP_ID: { type: "text", value: "notes" },
    // The tenant-neutral build's placeholders, which the deployer rewrites.
    EVERYAPP_IDENTITY_ISSUER: {
      type: "text",
      value: BUILD_SENTINEL.gatewayUrl,
    },
    EVERYAPP_IDENTITY_PUBLIC_KEYS: {
      type: "text",
      value: JSON.stringify([BUILD_SENTINEL.publicKey]),
    },
    SYNC: {
      type: "durable-object",
      worker: BUILD_SENTINEL.workerName,
      exportName: "SyncDO",
    },
  },
  exports: { SyncDO: { type: "durable-object", storage: "sqlite" } },
  manifest: { type: "partial", mainModule: "index.js", modules: {} },
};
const TARGET: DeployTarget = {
  appId: "notes",
  organizationId: "org-acme",
  workerName: "every-acme-notes",
  gatewayUrl: "https://gateway.example.com",
  identityPublicKey: "PEM",
  d1: {},
  limits: LIMITS,
  durableObjects: { liveClasses: [], migrationTag: null },
};

describe("selfHostedMetadata", () => {
  it("preserves the SDK's class exports and Analytics Engine dataset names", () => {
    const manifest = {
      id: "notes",
      resources: {
        durableObjects: [{ name: "SYNC", className: "SyncDO" }],
        workflows: [{ name: "RUN", className: "RunWorkflow" }],
        analyticsEngine: [{ name: "EVENTS" }],
      },
    };
    const target: InstallTarget = {
      workerName: TARGET.workerName,
      organizationId: TARGET.organizationId,
      accountId: "a".repeat(32),
      gatewayUrl: TARGET.gatewayUrl,
      identityPublicKeys: [TARGET.identityPublicKey],
      resources: { d1: {}, kv: {}, r2: {} },
      declared: manifest.resources,
    };
    vi.stubEnv("EVERYAPP_BUILD", "1");
    try {
      const { entrypoint: _entrypoint, ...worker } = everyAppWorker({
        manifest,
        entrypoint: "./src/entry.worker.ts",
        ctx: { mode: "production" },
      });
      // The installer receives serialized Build Output, not SDK objects.
      const built: BuiltWorkerConfig = JSON.parse(
        JSON.stringify({
          ...worker,
          manifest: { type: "partial", mainModule: "index.js", modules: {} },
        }),
      );
      const installed = installWorkerConfig(built, target);
      validateWorkerBuildOutput(installed);
      expect(appPolicyProblems(installed, target)).toEqual([]);
      expect(
        selfHostedMetadata(installed, target, manifest, {}).bindings,
      ).toEqual(
        expect.arrayContaining([
          {
            type: "durable_object_namespace",
            name: "SYNC",
            class_name: "SyncDO",
          },
          {
            type: "workflow",
            name: "RUN",
            workflow_name: "every-acme-notes--run",
            class_name: "RunWorkflow",
            script_name: TARGET.workerName,
          },
          {
            type: "analytics_engine",
            name: "EVENTS",
            dataset: "every-acme-notes--events",
          },
        ]),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("binds a Pipelines stream by its id", () => {
    const installed = {
      env: { EVENTS: { type: "pipeline", streamId: "0f3a9c" } },
    } as unknown as BuiltWorkerConfig;
    const target = {
      workerName: TARGET.workerName,
      organizationId: TARGET.organizationId,
    } as InstallTarget;
    expect(
      selfHostedMetadata(installed, target, { id: "events" } as Manifest, {})
        .bindings,
    ).toEqual([{ type: "pipelines", name: "EVENTS", stream: "0f3a9c" }]);
  });
});

describe("bundleProblems", () => {
  it("lets an everyAppWorker() build, placeholders and all, through", () => {
    expect(bundleProblems(WORKER, MANIFEST, LIMITS, false)).toEqual([]);
  });

  it("writes no manifest binding for a build that declares none", () => {
    const { bindings } = buildUserWorkerMetadata({
      worker: WORKER,
      manifest: MANIFEST,
      target: TARGET,
    });
    expect(bindings!.map((binding) => binding.name)).not.toContain(
      "EVERYAPP_MANIFEST",
    );
  });

  it("takes an older build's JSON manifest binding, and writes it from the deploy's manifest, never the bundle's", () => {
    const worker = {
      ...WORKER,
      env: {
        ...WORKER.env,
        EVERYAPP_MANIFEST: { type: "json", value: { id: "notes", forged: 1 } },
      },
    };
    expect(bundleProblems(worker, MANIFEST, LIMITS, false)).toEqual([]);
    const { bindings } = buildUserWorkerMetadata({
      worker,
      manifest: MANIFEST,
      target: TARGET,
    });
    expect(bindings).toContainEqual({
      type: "json",
      name: "EVERYAPP_MANIFEST",
      json: MANIFEST,
    });
    expect(JSON.stringify(bindings)).not.toContain("forged");
    expect(
      bundleProblems(
        {
          ...WORKER,
          env: {
            ...WORKER.env,
            EVERYAPP_MANIFEST: { type: "text", value: "{}" },
          },
        },
        MANIFEST,
        LIMITS,
        false,
      ),
    ).toEqual([expect.stringMatching(/^EVERYAPP_MANIFEST .*as JSON/)]);
  });

  it("writes an older build's manifest, well over 5 kB, without its setup text, for a hosted and a self-hosted install", () => {
    const manifest = {
      ...MANIFEST,
      features: Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [
          `feature-${index}`,
          {
            name: `Feature ${index}`,
            why: `What feature ${index} gives the app, in a sentence long enough to count towards Cloudflare's limit.`,
            steps: ["Make a key in the provider's dashboard.", "Paste it."],
          },
        ]),
      ),
    };
    const bytes = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value)).length;
    expect(bytes(manifest)).toBeGreaterThan(7000);
    const worker = {
      ...WORKER,
      env: {
        ...WORKER.env,
        EVERYAPP_MANIFEST: { type: "json", value: manifest },
      },
    };
    const held = Object.fromEntries(
      Object.entries(manifest.features).map(([id, { name }]) => [id, { name }]),
    );

    const hosted = buildUserWorkerMetadata({
      worker,
      manifest,
      target: TARGET,
    }).bindings!.find((binding) => binding.name === "EVERYAPP_MANIFEST");
    expect(hosted).toEqual({
      type: "json",
      name: "EVERYAPP_MANIFEST",
      json: { ...MANIFEST, features: held },
    });
    expect(bytes((hosted as { json: unknown }).json)).toBeLessThanOrEqual(5000);

    const selfHosted = selfHostedMetadata(
      worker as unknown as BuiltWorkerConfig,
      {
        workerName: TARGET.workerName,
        organizationId: TARGET.organizationId,
        accountId: "a".repeat(32),
        gatewayUrl: TARGET.gatewayUrl,
        identityPublicKeys: [TARGET.identityPublicKey],
        resources: { d1: {}, kv: {}, r2: {} },
      },
      manifest,
      {},
    ).bindings!.find((binding) => binding.name === "EVERYAPP_MANIFEST");
    expect(JSON.parse((selfHosted as { json: string }).json)).toEqual({
      ...MANIFEST,
      features: held,
    });
  });

  it("refuses an assets binding when the upload has no assets", () => {
    const withAssets = {
      ...WORKER,
      env: { ...WORKER.env, ASSETS: { type: "assets" } },
    };
    expect(bundleProblems(withAssets, MANIFEST, LIMITS, true)).toEqual([]);
    expect(bundleProblems(withAssets, MANIFEST, LIMITS, false)).toEqual([
      expect.stringMatching(/^ASSETS .*assets directory is empty/),
    ]);
  });

  it("refuses helper Workers, Workflows, KV, secrets and too many classes", () => {
    const problems = bundleProblems(
      WORKER,
      {
        id: "notes",
        workers: [{ name: "audit" }],
        secrets: ["GITHUB_TOKEN"],
        resources: {
          kv: ["KV"],
          workflows: [{ name: "RUN", className: "Run" }],
          durableObjects: ["A", "B", "C"].map((c) => ({
            name: c,
            className: c,
          })),
        },
      },
      LIMITS,
      false,
    );
    expect(problems.join("\n")).toMatch(
      /helper Workers[\s\S]*Workflows[\s\S]*KV[\s\S]*secrets[\s\S]*3 Durable Object classes/,
    );
  });

  it("refuses Email sending bindings, which the platform's account would send", () => {
    expect(
      bundleProblems(
        WORKER,
        {
          ...MANIFEST,
          resources: {
            ...MANIFEST.resources,
            sendEmail: [
              {
                name: "EMAIL",
                allowedSenderAddresses: ["noreply@example.com"],
              },
            ],
          },
        },
        LIMITS,
        false,
      ),
    ).toEqual([
      "it declares Email sending bindings (resources.sendEmail), which third-party apps can't have; send through the Gateway's email capability",
    ]);
  });

  it("refuses a Worker not built with the sentinel inputs, or that sets more", () => {
    expect(
      bundleProblems(
        { ...WORKER, name: "every-acme-notes", tailConsumers: [] },
        MANIFEST,
        LIMITS,
        false,
      ),
    ).toEqual([
      expect.stringContaining('named "every-acme-notes"'),
      "it sets tailConsumers, which third-party Workers can't",
      // Its class now looks like another Worker's.
      expect.stringContaining("SYNC binds another Worker's Durable Object"),
    ]);
    expect(
      bundleProblems(
        { ...WORKER, compatibilityFlags: ["experimental"] },
        MANIFEST,
        LIMITS,
        false,
      ),
    ).toEqual(["compatibility flag experimental isn't allowed"]);
  });
});

describe("buildUserWorkerMetadata", () => {
  it("starts a new Worker's classes with the first migration, then the next", () => {
    expect(
      buildUserWorkerMetadata({
        worker: WORKER,
        manifest: MANIFEST,
        target: TARGET,
      }).migrations,
    ).toEqual({ new_tag: "everyapp-v1", new_sqlite_classes: ["SyncDO"] });
    expect(
      buildUserWorkerMetadata({
        worker: WORKER,
        manifest: MANIFEST,
        target: {
          ...TARGET,
          durableObjects: {
            liveClasses: ["SyncDO"],
            migrationTag: "everyapp-v1",
          },
        },
      }).migrations,
    ).toBeUndefined();
  });

  it("never drops a live class, or follows a tag it didn't write", () => {
    expect(() =>
      buildUserWorkerMetadata({
        worker: { ...WORKER, env: {}, exports: {} },
        manifest: { id: "notes" },
        target: {
          ...TARGET,
          durableObjects: {
            liveClasses: ["SyncDO"],
            migrationTag: "everyapp-v1",
          },
        },
      }),
    ).toThrow(/drops the Durable Object class SyncDO/);
    expect(() =>
      buildUserWorkerMetadata({
        worker: WORKER,
        manifest: MANIFEST,
        target: {
          ...TARGET,
          durableObjects: { liveClasses: [], migrationTag: "v7" },
        },
      }),
    ).toThrow(/migration tag "v7"/);
  });
});

describe("bindingMismatches", () => {
  it("compares by name, whatever the key order, and names every difference", () => {
    const sent = [
      { type: "plain_text" as const, name: "A", text: "1" },
      { type: "d1" as const, name: "DB", id: "x" },
    ];
    expect(
      bindingMismatches(
        sent,
        [
          { id: "x", name: "DB", type: "d1" },
          { text: "1", name: "A", type: "plain_text" },
        ],
        "every-acme-notes",
      ),
    ).toEqual([]);
    expect(
      bindingMismatches(
        sent,
        [
          { type: "plain_text", name: "A", text: "2" },
          { type: "kv_namespace", name: "KV", namespace_id: "y" },
        ],
        "every-acme-notes",
      ),
    ).toEqual(["A", "DB", "KV"]);
  });

  it("accepts the fields Cloudflare adds, but not another Worker's class, a changed prop or a binding twice", () => {
    const sent = [
      {
        type: "service" as const,
        name: "EVERY_APP_GATEWAY",
        service: "every-app-gateway",
        entrypoint: "AppGateway",
        props: { organizationId: "org-acme", appId: "notes" },
      },
      {
        type: "durable_object_namespace" as const,
        name: "SYNC",
        class_name: "SyncDO",
      },
      { type: "d1" as const, name: "DB", id: "x" },
    ];
    // As the live API lists them: an environment on the service binding,
    // the namespace and Worker on the Durable Object binding.
    const listed = [
      { ...sent[0], environment: "production" },
      {
        ...sent[1],
        namespace_id: "0123456789abcdef0123456789abcdef",
        script_name: "every-acme-notes",
      },
      sent[2],
    ];
    expect(bindingMismatches(sent, listed, "every-acme-notes")).toEqual([]);
    expect(
      bindingMismatches(
        sent,
        [
          {
            ...listed[0],
            props: { organizationId: "org-beta", appId: "notes" },
          },
          { ...listed[1], script_name: "every-beta-notes" },
          sent[2],
          { ...sent[2], id: "y" },
        ],
        "every-acme-notes",
      ),
    ).toEqual(["DB", "EVERY_APP_GATEWAY", "SYNC"]);
    // A field the deployer sent may not go missing, or change type.
    expect(
      bindingMismatches(
        sent,
        [
          {
            type: "service",
            name: "EVERY_APP_GATEWAY",
            service: "every-app-gateway",
          },
          { ...listed[1], type: "durable_object_namespace_v2" },
          sent[2],
        ],
        "every-acme-notes",
      ),
    ).toEqual(["EVERY_APP_GATEWAY", "SYNC"]);
  });
});
