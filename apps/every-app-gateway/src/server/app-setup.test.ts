import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ env: {} }));
// Whether the Gateway holds Slack's client, as D1 says: a write on another
// isolate flips it without touching this one's cache.
const slackClient = vi.hoisted(() => ({ held: false }));
vi.mock("@/server/oauth/client", () => ({
  resolveOAuthClient: async () => (slackClient.held ? {} : null),
}));
vi.mock("@/server/providers", async () => {
  const { OAUTH_PRESETS, providerRegistry } = await import(
    "@every-app/sdk/internal"
  );
  const registry = providerRegistry([
    { id: "slack", spec: OAUTH_PRESETS["slack"] },
  ]);
  return {
    gatewayProviders: async () => registry,
    readGatewayProviders: async () => registry,
  };
});

import { BUILTIN_PROVIDERS } from "@every-app/sdk/internal";
import {
  appIsReady,
  appSetupFor,
  appSettingsReport,
  currentAppSetupDeps,
  resetAppSetupCacheForTests,
  type AppSetupDeps,
  type AppSetupInput,
} from "./app-setup";

const OPENSEO = {
  id: "openseo",
  providers: ["openrouter"],
  capabilities: {
    dataforseo: { access: "read", why: "Keyword data." },
    context: { access: "read" },
  },
  features: {
    rendering: {
      name: "Rendering",
      why: "Audits of JS sites.",
      capabilities: ["context"],
    },
  },
};

const ANALYTICS = {
  id: "analytics",
  secrets: ["MAIN_SECRET"],
  capabilities: {
    members: { access: "read" },
    email: { access: "write" },
  },
  features: {
    reports: {
      name: "Email reports",
      why: "Mails reports.",
      capabilities: ["email"],
    },
  },
};

const INBOX = {
  id: "inbox",
  providers: ["openrouter"],
  capabilities: { email: { access: "write" } },
};

function input(
  manifest: unknown,
  overrides: Partial<AppSetupInput> = {},
): AppSetupInput {
  const id = (manifest as { id: string }).id;
  return {
    rowId: `row-${id}`,
    versionId: "v1",
    secretNames: null,
    appId: id,
    tier: "service_binding",
    manifest,
    canFix: true,
    ...overrides,
  };
}

function deps(
  settings: Record<string, unknown>,
  emailConfigured = false,
): AppSetupDeps {
  return {
    settings,
    emailConfigured: async () => emailConfigured,
    // The catalog alone: the registered rows have their own test (server/providers).
    providers: async () => BUILTIN_PROVIDERS,
  };
}

describe("appSetupFor", () => {
  beforeEach(() => resetAppSetupCacheForTests());

  it("is null for an app that declares nothing to set, or whose manifest can't be read", async () => {
    expect(await appSetupFor(input({ id: "todo" }), deps({}))).toBeNull();
    expect(
      await appSetupFor(
        input({ id: "todo" }, { manifest: "{not json" }),
        deps({}),
      ),
    ).toBeNull();
    expect(
      await appSetupFor(input({ id: "todo" }, { manifest: null }), deps({})),
    ).toBeNull();
  });

  it("says what is unmet and the one command that opens the app, from the Gateway's env", async () => {
    const setup = await appSetupFor(
      input(OPENSEO),
      deps({ OPENROUTER_API_KEY: "sk", CONTEXT_API_KEY: "" }),
    );
    expect(setup).toMatchObject({ ready: false });
    expect(setup!.unmet.map((setting) => setting.id)).toEqual(["dataforseo"]);
    expect(setup!.unmet[0]).toMatchObject({
      label: "DataForSEO",
      names: ["DATAFORSEO_API_KEY"],
      why: "Keyword data.",
      docs: "https://app.dataforseo.com/api-access",
    });
    expect(
      setup!.settings.find((setting) => setting.id === "context"),
    ).toMatchObject({ set: false, blocking: false, feature: "rendering" });
    // The optional feature that's off never keeps the app closed.
    expect(setup!.features).toEqual([
      expect.objectContaining({
        id: "rendering",
        required: false,
        state: "off",
        settings: ["context"],
      }),
    ]);
    expect(setup!.command).toEqual({
      command: "pnpm everyapp configure openseo",
    });
  });

  it("keeps the app closed on a required feature, never on an optional one half set", async () => {
    const manifest = {
      id: "birds",
      secrets: ["BIRDS_SECRETS_KEY"],
      features: {
        github: {
          name: "GitHub",
          required: true,
          why: "Pushes branches.",
          settings: [{ name: "GITHUB_APP_ID" }],
          secrets: ["GITHUB_APP_PRIVATE_KEY"],
        },
        slack: {
          name: "Slack",
          why: "Talks in Slack.",
          secrets: ["SLACK_SIGNING_SECRET", "SLACK_BOT_TOKEN"],
        },
      },
    };
    const closed = await appSetupFor(
      input(manifest, {
        secretNames: ["BIRDS_SECRETS_KEY", "SLACK_SIGNING_SECRET"],
      }),
      deps({}),
    );
    expect(closed!.unmet.map((setting) => setting.id)).toEqual([
      "GITHUB_APP_PRIVATE_KEY",
      "GITHUB_APP_ID",
    ]);
    expect(
      closed!.features.map((feature) => [feature.id, feature.state]),
    ).toEqual([
      ["github", "off"],
      ["slack", "incomplete"],
    ]);
    const open = await appSetupFor(
      input(manifest, {
        secretNames: [
          "BIRDS_SECRETS_KEY",
          "SLACK_SIGNING_SECRET",
          "GITHUB_APP_ID",
          "GITHUB_APP_PRIVATE_KEY",
        ],
      }),
      deps({}),
    );
    expect(open).toMatchObject({ ready: true, command: null });
    expect(open!.features.map((feature) => feature.state)).toEqual([
      "ready",
      "incomplete",
    ]);
  });

  it("reads the stored manifest's JSON as the row holds it", async () => {
    const setup = await appSetupFor(
      input(OPENSEO, { manifest: JSON.stringify(OPENSEO) }),
      deps({
        OPENROUTER_API_KEY: "sk",
        DATAFORSEO_API_KEY: "login:password",
      }),
    );
    expect(setup).toMatchObject({ ready: true, command: null });
  });

  it("takes the app's own secrets from the recorded names, and never blocks on names never recorded", async () => {
    const unknown = await appSetupFor(input(ANALYTICS), deps({}));
    expect(unknown).toMatchObject({ ready: true, command: null });
    expect(
      unknown!.settings.find((setting) => setting.id === "MAIN_SECRET"),
    ).toMatchObject({ set: null, blocking: false });

    const unset = await appSetupFor(
      input(ANALYTICS, { secretNames: [] }),
      deps({}),
    );
    expect(unset!.ready).toBe(false);
    expect(unset!.command).toEqual({
      command: "pnpm everyapp configure analytics",
    });

    const set = await appSetupFor(
      input(ANALYTICS, { secretNames: ["MAIN_SECRET"] }),
      deps({}),
    );
    expect(set!.ready).toBe(true);
  });

  it("counts email configured by the gateway's own rule, not by its setting names", async () => {
    const unconfigured = await appSetupFor(
      input(INBOX),
      deps({ OPENROUTER_API_KEY: "sk", EMAIL_FROM: "hi@example.com" }, false),
    );
    expect(unconfigured!.unmet.map((setting) => setting.id)).toEqual(["email"]);
    const configured = await appSetupFor(
      input(INBOX, { rowId: "row-inbox-2" }),
      deps({ OPENROUTER_API_KEY: "sk" }, true),
    );
    expect(configured!.ready).toBe(true);
  });

  it("leaves the command out for a reader who can't run it", async () => {
    const setup = await appSetupFor(
      input(OPENSEO, { canFix: false }),
      deps({}),
    );
    expect(setup!.ready).toBe(false);
    expect(setup!.unmet.length).toBeGreaterThan(0);
    expect(setup!.command).toBeNull();
  });

  it("doesn't evaluate a dispatch-tier app", async () => {
    expect(
      await appSetupFor(input(OPENSEO, { tier: "dispatch" }), deps({})),
    ).toBeNull();
    expect(
      await appIsReady(input(OPENSEO, { tier: "dispatch" }), deps({})),
    ).toBe(true);
  });

  it("caches the report by row, version and recorded names", async () => {
    const first = await appSettingsReport(input(ANALYTICS), deps({}));
    const again = await appSettingsReport(input(ANALYTICS), deps({}));
    expect(again).toBe(first);
    const recorded = await appSettingsReport(
      input(ANALYTICS, { secretNames: ["MAIN_SECRET"] }),
      deps({}),
    );
    expect(recorded).not.toBe(first);
    const redeployed = await appSettingsReport(
      input(ANALYTICS, { versionId: "v2" }),
      deps({}),
    );
    expect(redeployed).not.toBe(first);
    expect(await appIsReady(input(ANALYTICS), deps({}))).toBe(true);
  });
});

describe("currentAppSetupDeps", () => {
  const CHAT = {
    id: "chat",
    capabilities: {
      slack: { access: "write", scopes: ["chat:write"], why: "Posts." },
    },
  };

  beforeEach(() => {
    resetAppSetupCacheForTests();
    slackClient.held = false;
  });

  it("shows a client set on another isolate on the next list, where the gate's cache catches up later", async () => {
    expect(await appIsReady(input(CHAT))).toBe(false);
    slackClient.held = true;
    expect(await appIsReady(input(CHAT))).toBe(false);
    expect(await appSetupFor(input(CHAT), currentAppSetupDeps())).toMatchObject(
      { ready: true },
    );
    // The list's read refreshed this isolate's cache too.
    expect(await appIsReady(input(CHAT))).toBe(true);
  });
});
