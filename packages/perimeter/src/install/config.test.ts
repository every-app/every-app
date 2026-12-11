import {
  BUILD_SENTINEL,
  everyAppAuxiliaryWorker,
  everyAppWorker,
  resourceSentinel,
} from "@every-app/sdk/cloudflare";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installWorkerConfig, type InstallTarget } from "./config";
import { largeManifest } from "../manifest/workerManifest.fixture";

const PUBLIC_KEYS = [
  "-----BEGIN PUBLIC KEY-----\nMIIBcurrent\n-----END PUBLIC KEY-----\n",
  "-----BEGIN PUBLIC KEY-----\nMIIBnext\n-----END PUBLIC KEY-----\n",
];

const MANIFEST = {
  id: "seo",
  resources: {
    d1: ["DB"],
    kv: ["KV"],
    r2: ["R2", "MEDIA"],
    hyperdrive: [{ name: "HYPERDRIVE" }],
    durableObjects: [
      { name: "CHAT", className: "ChatAgent" },
      { name: "SCRATCHPAD", className: "Scratchpad", worker: "audit" },
    ],
    workflows: [
      { name: "RANK_CHECK", className: "RankCheckWorkflow" },
      { name: "SITE_AUDIT", className: "SiteAuditWorkflow", worker: "audit" },
    ],
  },
  workers: [{ name: "audit", binding: "AUDIT_ENGINE" }],
} as const;

const TARGET: InstallTarget = {
  workerName: "every-acme-seo",
  organizationId: "org-acme",
  accountId: "0123456789abcdef0123456789abcd01",
  gatewayUrl: "https://apps.example.com",
  identityPublicKeys: PUBLIC_KEYS,
  resources: {
    d1: { DB: { name: "every-acme-seo", id: "d1-uuid" } },
    kv: { KV: { id: "kv-id" } },
    hyperdrive: { HYPERDRIVE: { id: "hd-id" } },
    r2: {
      R2: { name: "every-acme-seo" },
      MEDIA: { name: "every-acme-seo--media" },
    },
  },
  helperWorkers: ["every-acme-seo--audit"],
};

/** What `cf build` writes for the app's Worker and its helper: tenant-neutral. */
function build(): { app: Record<string, any>; audit: Record<string, any> } {
  const options = { manifest: MANIFEST, ctx: { mode: "production" } } as const;
  const { entrypoint: _app, ...app } = everyAppWorker({
    ...options,
    entrypoint: "./src/entry.worker.ts",
  });
  const { entrypoint: _audit, ...audit } = everyAppAuxiliaryWorker({
    ...options,
    worker: "audit",
    entrypoint: "./src/audit.ts",
  });
  const bundle = { type: "partial", mainModule: "index.js", modules: {} };
  return {
    app: { ...structuredClone(app), manifest: bundle },
    audit: { ...structuredClone(audit), manifest: bundle },
  };
}

beforeEach(() => {
  vi.stubEnv("EVERYAPP_BUILD", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("installWorkerConfig", () => {
  it("installs the app's Worker: its name, identity, gateway and every resource", () => {
    const { app } = build();
    const installed = installWorkerConfig(app, TARGET);

    expect(installed["name"]).toBe("every-acme-seo");
    expect(installed["env"]).toMatchObject({
      EVERYAPP_APP_ID: { type: "text", value: "seo" },
      EVERYAPP_AUDIENCE: { type: "text", value: "every-acme-seo" },
      EVERYAPP_IDENTITY_PUBLIC_KEYS: {
        type: "text",
        value: JSON.stringify(PUBLIC_KEYS),
      },
      EVERYAPP_IDENTITY_ISSUER: {
        type: "text",
        value: "https://apps.example.com",
      },
      EVERY_APP_GATEWAY: {
        type: "worker",
        worker: "every-app-gateway",
        exportName: "AppGateway",
        props: {
          organizationId: "org-acme",
          appId: "seo",
          workerName: "every-acme-seo",
        },
      },
      GATEWAY_URL: { type: "secret" },
      EVERY_APP_ORG_ID: { type: "secret" },
      DB: { type: "d1", name: "every-acme-seo", id: "d1-uuid" },
      KV: { type: "kv", id: "kv-id" },
      HYPERDRIVE: { type: "hyperdrive", id: "hd-id" },
      R2: { type: "r2", name: "every-acme-seo" },
      MEDIA: { type: "r2", name: "every-acme-seo--media" },
      CHAT: {
        type: "durable-object",
        worker: "every-acme-seo",
        exportName: "ChatAgent",
      },
      SCRATCHPAD: {
        type: "durable-object",
        worker: "every-acme-seo--audit",
        exportName: "Scratchpad",
      },
      RANK_CHECK: {
        type: "workflow",
        name: "every-acme-seo--rank-check",
        worker: "every-acme-seo",
      },
      SITE_AUDIT: {
        type: "workflow",
        name: "every-acme-seo--site-audit",
        worker: "every-acme-seo--audit",
      },
      AUDIT_ENGINE: { type: "worker", worker: "every-acme-seo--audit" },
    });
    expect(installed["exports"]).toEqual({
      ChatAgent: { type: "durable-object", storage: "sqlite" },
      RankCheckWorkflow: {
        type: "workflow",
        name: "every-acme-seo--rank-check",
      },
    });
    expect(JSON.stringify(installed)).not.toContain("sentinel");
    // A copy: the build it was given is as it was.
    expect(app["name"]).toBe(BUILD_SENTINEL.workerName);
  });

  it("installs a helper Worker under its own name, with the app's identity", () => {
    const { audit } = build();
    const installed = installWorkerConfig(audit, TARGET);

    expect(installed["name"]).toBe("every-acme-seo--audit");
    expect(installed["env"]).toMatchObject({
      EVERY_APP_GATEWAY: {
        props: {
          organizationId: "org-acme",
          appId: "seo",
          workerName: "every-acme-seo",
        },
      },
      DB: { type: "d1", name: "every-acme-seo", id: "d1-uuid" },
      SCRATCHPAD: { worker: "every-acme-seo--audit" },
    });
    expect(installed["exports"]).toEqual({
      Scratchpad: { type: "durable-object", storage: "sqlite" },
      SiteAuditWorkflow: {
        type: "workflow",
        name: "every-acme-seo--site-audit",
      },
    });
  });

  it("gives a shared app's Workers no organization to pin themselves to", () => {
    const { app, audit } = build();
    for (const config of [app, audit]) {
      const env = installWorkerConfig(config, { ...TARGET, shared: true })[
        "env"
      ];
      expect(env).not.toHaveProperty("EVERY_APP_ORG_ID");
      expect(env).toMatchObject({
        EVERYAPP_SHARED: { type: "text", value: "1" },
        GATEWAY_URL: { type: "secret" },
        EVERY_APP_GATEWAY: { props: { organizationId: "org-acme" } },
      });
    }
  });

  it("adds a tombstone for each deleted Durable Object class, on the app's Worker only", () => {
    const { app, audit } = build();
    const target = { ...TARGET, deletedDurableObjects: ["OldSyncDO"] };

    expect(installWorkerConfig(app, target)["exports"]).toMatchObject({
      ChatAgent: { type: "durable-object", storage: "sqlite" },
      OldSyncDO: { type: "durable-object", state: "deleted" },
    });
    expect(installWorkerConfig(audit, target)["exports"]).not.toHaveProperty(
      "OldSyncDO",
    );
    expect(() =>
      installWorkerConfig(app, {
        ...TARGET,
        deletedDurableObjects: ["ChatAgent"],
      }),
    ).toThrow(expect.objectContaining({ code: "APP_POLICY" }));
  });

  it("refuses a resource the build binds but the deploy didn't provision, naming it", () => {
    const { app } = build();
    const { KV: _kv, ...kv } = TARGET.resources.kv ?? {};
    expect(() =>
      installWorkerConfig(app, {
        ...TARGET,
        resources: { ...TARGET.resources, kv },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "INSTALL_INPUTS_MISSING",
        message: expect.stringContaining("KV namespace KV"),
      }),
    );
  });

  it("leaves a resource bound by hand for the policy to judge", () => {
    const { app } = build();
    app["env"].EXTRA = { type: "hyperdrive", id: "h-1" };
    // Named after the Worker by hand, as chef's `bindings.r2({ name: worker.name })`.
    app["env"].BUCKET = { type: "r2", name: BUILD_SENTINEL.workerName };

    const env = installWorkerConfig(app, TARGET)["env"];
    expect(env.EXTRA).toEqual({ type: "hyperdrive", id: "h-1" });
    expect(env.BUCKET).toEqual({ type: "r2", name: "every-acme-seo" });
  });

  it("takes an undeclared R2 bucket named after the Worker as one bound by hand", () => {
    const { app } = build();
    const { R2: _r2, ...r2 } = TARGET.resources.r2 ?? {};
    const installed = installWorkerConfig(app, {
      ...TARGET,
      resources: { ...TARGET.resources, r2 },
      declared: { r2: ["MEDIA"] },
    });
    expect(installed["env"].R2).toEqual({ type: "r2", name: "every-acme-seo" });
  });

  it("installs a bucket from an older SDK's placeholder", () => {
    const { app } = build();
    app["env"].MEDIA = { type: "r2", name: resourceSentinel("MEDIA") };
    expect(installWorkerConfig(app, TARGET)["env"].MEDIA).toEqual({
      type: "r2",
      name: "every-acme-seo--media",
    });
  });

  it("refuses a declared bucket the deploy didn't provision", () => {
    const { app } = build();
    const { MEDIA: _media, ...r2 } = TARGET.resources.r2 ?? {};
    expect(() =>
      installWorkerConfig(app, {
        ...TARGET,
        resources: { ...TARGET.resources, r2 },
        declared: { r2: ["R2", "MEDIA"] },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "INSTALL_INPUTS_MISSING",
        message: expect.stringContaining("R2 bucket MEDIA"),
      }),
    );
  });

  it("refuses an output a placeholder survives in", () => {
    const { app } = build();
    app["env"].KEYS = {
      type: "text",
      value: `keys: ${BUILD_SENTINEL.publicKey}`,
    };
    expect(() => installWorkerConfig(app, TARGET)).toThrow(
      expect.objectContaining({
        code: "INSTALL_PLACEHOLDER_LEFT",
        message: expect.stringContaining("env.KEYS.value"),
      }),
    );
  });

  it("writes the install's values as they are, `$` patterns and all", () => {
    const { app } = build();
    const env = installWorkerConfig(app, {
      ...TARGET,
      gatewayUrl: "https://apps.example.com/$&",
    })["env"];
    expect(env.EVERYAPP_IDENTITY_ISSUER.value).toBe(
      "https://apps.example.com/$&",
    );
  });

  it("refuses a Workflow whose installed name is over Cloudflare's limit", () => {
    const { app } = build();
    expect(() =>
      installWorkerConfig(app, {
        ...TARGET,
        workerName: `every-${"a".repeat(50)}`,
      }),
    ).toThrow(
      expect.objectContaining({
        code: "WORKFLOW_NAME_TOO_LONG",
        message: expect.stringContaining("RANK_CHECK"),
      }),
    );
  });

  it("knows the placeholders the SDK builds with", () => {
    const { app } = build();
    expect(app["env"].DB).toEqual({
      type: "d1",
      name: resourceSentinel("DB"),
      id: resourceSentinel("DB"),
    });
    expect(app["env"].EVERYAPP_IDENTITY_ISSUER.value).toBe(
      BUILD_SENTINEL.gatewayUrl,
    );
  });
});

describe("installWorkerConfig and Pipelines into an R2 Data Catalog", () => {
  const ACCOUNT = "0123456789abcdef0123456789abcd01";
  const EVENTS = {
    id: "events",
    resources: {
      r2: [{ name: "LAKE", catalog: {} }],
      pipelines: [
        {
          name: "EVENTS",
          bucket: "LAKE",
          table: "events",
          schema: [{ name: "event", type: "string" }],
        },
      ],
    },
    workers: [{ name: "ingest" }],
  } as const;
  const CATALOG = {
    accountId: ACCOUNT,
    bucket: "every-acme-events--lake",
    warehouse: `${ACCOUNT}_every-acme-events--lake`,
    catalogUri: `https://catalog.cloudflarestorage.com/${ACCOUNT}/every-acme-events--lake`,
    sqlUrl: `https://api.sql.cloudflarestorage.com/api/v1/accounts/${ACCOUNT}/basin-sql/query/every-acme-events--lake`,
  };
  const EVENTS_TARGET: InstallTarget = {
    ...TARGET,
    workerName: "every-acme-events",
    accountId: ACCOUNT,
    resources: {
      r2: { LAKE: { name: "every-acme-events--lake" } },
      pipelines: {
        EVENTS: { stream: "every_acme_events__events", streamId: "0f3a9c" },
      },
      catalogs: { LAKE: CATALOG },
    },
    helperWorkers: ["every-acme-events--ingest"],
  };
  const events = () => {
    const options = { manifest: EVENTS, ctx: { mode: "production" } } as const;
    const { entrypoint: _app, ...app } = everyAppWorker({
      ...options,
      entrypoint: "./src/entry.worker.ts",
    });
    const { entrypoint: _ingest, ...ingest } = everyAppAuxiliaryWorker({
      ...options,
      worker: "ingest",
      entrypoint: "./src/ingest.ts",
    });
    return {
      app: structuredClone(app) as Record<string, any>,
      ingest: structuredClone(ingest) as Record<string, any>,
    };
  };

  it("binds the provisioned stream id and the catalog's addresses", () => {
    const { app, ingest } = events();
    for (const config of [app, ingest]) {
      const env = installWorkerConfig(config, EVENTS_TARGET)["env"];
      expect(env.EVENTS).toEqual({ type: "pipeline", streamId: "0f3a9c" });
      expect(env.LAKE_CATALOG).toEqual({ type: "json", value: CATALOG });
      expect(env.LAKE).toMatchObject({
        type: "r2",
        name: "every-acme-events--lake",
      });
    }
  });

  it("refuses a stream or catalog the build binds but the deploy didn't provision", () => {
    const { app } = events();
    expect(() =>
      installWorkerConfig(structuredClone(app), {
        ...EVENTS_TARGET,
        resources: { ...EVENTS_TARGET.resources, pipelines: {} },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "INSTALL_INPUTS_MISSING",
        message: expect.stringContaining("EVENTS"),
      }),
    );
    expect(() =>
      installWorkerConfig(structuredClone(app), {
        ...EVENTS_TARGET,
        resources: { ...EVENTS_TARGET.resources, catalogs: {} },
      }),
    ).toThrow(
      expect.objectContaining({
        code: "INSTALL_INPUTS_MISSING",
        message: expect.stringContaining("the R2 Data Catalog of bucket LAKE"),
      }),
    );
  });

  it("leaves an app's own json bindings with a bucket field to the usual rewrite", () => {
    const { app } = events();
    app["env"].EXPORTS = { type: "json", value: { bucket: "exports" } };
    app["env"].SETTINGS = {
      type: "json",
      value: { bucket: resourceSentinel("LAKE"), format: "csv" },
    };
    const env = installWorkerConfig(app, EVENTS_TARGET)["env"];
    expect(env.EXPORTS.value).toEqual({ bucket: "exports" });
    expect(env.SETTINGS.value).toMatchObject({ format: "csv" });
    expect(env.SETTINGS.value).not.toEqual(CATALOG);
  });
});

describe("installWorkerConfig and AI Gateways", () => {
  const ACCOUNT = "0123456789abcdef0123456789abcd01";
  const NOTES = {
    id: "notes",
    resources: { aiGateway: [{ name: "AI_GATEWAY" }] },
    workers: [{ name: "digest" }],
  } as const;
  const GATEWAY = {
    id: "every-acme-notes-ai-gateway",
    accountId: ACCOUNT,
    url: `https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/every-acme-notes-ai-gateway`,
  };
  const NOTES_TARGET: InstallTarget = {
    ...TARGET,
    workerName: "every-acme-notes",
    accountId: ACCOUNT,
    resources: { aiGateway: { AI_GATEWAY: GATEWAY } },
    helperWorkers: ["every-acme-notes--digest"],
  };
  const notes = () => {
    const options = { manifest: NOTES, ctx: { mode: "production" } } as const;
    const { entrypoint: _app, ...app } = everyAppWorker({
      ...options,
      entrypoint: "./src/entry.worker.ts",
    });
    const { entrypoint: _digest, ...digest } = everyAppAuxiliaryWorker({
      ...options,
      worker: "digest",
      entrypoint: "./src/digest.ts",
    });
    return {
      app: structuredClone(app) as Record<string, any>,
      digest: structuredClone(digest) as Record<string, any>,
    };
  };

  it("gives each Worker's gateway binding the provisioned id, account and URL", () => {
    const { app, digest } = notes();
    for (const config of [app, digest]) {
      expect(
        installWorkerConfig(config, NOTES_TARGET)["env"].AI_GATEWAY,
      ).toEqual({
        type: "json",
        value: GATEWAY,
      });
    }
  });

  it("rewrites only a json binding whose value.id is its own binding's placeholder", () => {
    const { app } = notes();
    app["env"].FEATURES = { type: "json", value: { id: "plan", tier: "pro" } };
    app["env"].LIST = { type: "json", value: [resourceSentinel("LIST")] };
    // Another binding's placeholder: never handed the gateway.
    app["env"].COPY = {
      type: "json",
      value: { id: resourceSentinel("AI_GATEWAY") },
    };

    const env = installWorkerConfig(app, NOTES_TARGET)["env"];
    expect(env.FEATURES).toEqual({
      type: "json",
      value: { id: "plan", tier: "pro" },
    });
    expect(env.LIST).toEqual({
      type: "json",
      value: ["every-acme-notes--LIST"],
    });
    expect(env.COPY).toEqual({
      type: "json",
      value: { id: "every-acme-notes--AI_GATEWAY" },
    });
  });

  it("refuses a gateway the build binds but the deploy didn't provision", () => {
    const { app } = notes();
    expect(() =>
      installWorkerConfig(app, { ...NOTES_TARGET, resources: {} }),
    ).toThrow(
      expect.objectContaining({
        code: "INSTALL_INPUTS_MISSING",
        message: expect.stringContaining("AI Gateway AI_GATEWAY"),
      }),
    );
  });

  it("leaves a build without the manifest binding without one", () => {
    const { app } = notes();
    expect(app["env"]).not.toHaveProperty("EVERYAPP_MANIFEST");
    expect(installWorkerConfig(app, NOTES_TARGET)["env"]).not.toHaveProperty(
      "EVERYAPP_MANIFEST",
    );
  });

  it("writes an older build's manifest, well over 5 kB, without its setup text, so the upload takes it", () => {
    const { app } = notes();
    const manifest = largeManifest();
    app["env"].EVERYAPP_MANIFEST = { type: "json", value: manifest };
    const held = installWorkerConfig(app, NOTES_TARGET)["env"].EVERYAPP_MANIFEST
      .value;
    expect(JSON.stringify(manifest).length).toBeGreaterThan(7000);
    expect(JSON.stringify(held).length).toBeLessThanOrEqual(5000);
    expect(held.settings).toHaveLength(manifest.settings.length);
    expect(held.settings[0]).not.toHaveProperty("why");
  });

  it("refuses an older build whose manifest fits no Cloudflare variable", () => {
    const { app } = notes();
    app["env"].EVERYAPP_MANIFEST = {
      type: "json",
      value: {
        id: "notes",
        public: Array.from({ length: 300 }, (_, index) => ({
          path: `/a/rather/long/public/path/${index}`,
        })),
      },
    };
    expect(() => installWorkerConfig(app, NOTES_TARGET)).toThrow(
      expect.objectContaining({
        code: "INVALID_MANIFEST",
        message: expect.stringContaining("holds 5,000 at most"),
      }),
    );
  });

  it("writes the account wherever its placeholder is, before the Worker name it starts with", () => {
    const { app } = notes();
    app["env"].ACCOUNT_NOTE = {
      type: "text",
      value: `account ${BUILD_SENTINEL.accountId}`,
    };
    const env = installWorkerConfig(app, NOTES_TARGET)["env"];
    expect(env.ACCOUNT_NOTE).toEqual({
      type: "text",
      value: `account ${ACCOUNT}`,
    });
  });
});
