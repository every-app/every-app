/**
 * `everyapp provider add|list|show|remove` end to end, in a fake
 * Cloudflare account with a deployed gateway (its D1 a real SQLite with
 * the gateway's migrations, `providers` included): the row each writes,
 * every refusal before anything is written, what list and show report,
 * and the hidden `provider on|off` that run `mcp on|off`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  CAPABILITIES,
  capabilitySettings,
  OAUTH_PRESETS,
  oauthPreset,
  parseProviderSpec,
  providerBindingKey,
  providerSpecOf,
} from "@every-app/sdk/internal";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cfD1Database } from "@/lib/cf/d1";
import { applyGateway } from "@/lib/gateway/apply";
import { readInstall, writeInstall } from "@/lib/gateway/install";
import { GATEWAY_SCHEMA } from "@/lib/gateway/schema";
import { register } from "@/lib/gateway/registry";
import { openRelease, type GatewayRelease } from "@/lib/gateway/release";
import { registerPresetProviders } from "@/lib/gateway/providers";
import { ensureGatewayResources } from "@/lib/gateway/resources";
import { createHumanSink, createNdjsonSink, type EventSink } from "@/lib/output/events";
import { reportFailure } from "@/lib/output/report";
import { ACCOUNT_ID, FakeCloudflare } from "@/test/fakeCloudflare";
import { buildGatewayRelease } from "@/test/gatewayRelease";
import { makeTestHome } from "@/test/home";
import {

  addAny,
  addFromSpec,
  listProviders,
  MAX_SPEC_BYTES,
  removeRegistered,
  runMcpAlias,
  showProvider,
  updateProvider,
} from "./index";
import { addOAuth, disconnectProvider, listPresets, listProviderConnections } from "./oauth";

const GATEWAY = "every-app-gateway";

// A person at a terminal for the tests that set `terminal.on`: every
// "Which Gateway?" counted, answered with the first choice.
const terminal = vi.hoisted(() => ({ on: false, picks: 0 }));
vi.mock("@/lib/output/prompt", async (importOriginal) => {
  const prompt = await importOriginal<typeof import("@/lib/output/prompt")>();
  return {
    ...prompt,
    canPromptInTerminal: (json: boolean) => (terminal.on ? !json : prompt.canPromptInTerminal(json)),
    choose: async <T,>(question: string, choices: ReadonlyArray<{ value: T }>, asked?: object) => {
      if (!terminal.on) return prompt.choose(question, choices as never, asked);
      if (question === "Which Gateway?") terminal.picks += 1;
      return choices[0]!.value;
    },
  };
});

const NORTHWIND = {
  id: "northwind",
  name: "Northwind",
  docs: "https://developer.northwind.io/keys",
  hosts: ["api.northwind.io"],
  auth: { kind: "bearer", secret: "NORTHWIND_API_KEY" },
  hint: "A restricted key from the Northwind dashboard.",
  data: "account",
};

let account: FakeCloudflare;
let tarball: string;
let release: GatewayRelease;
let home: string;
let events: Array<Record<string, any>>;
const dirs: string[] = [];

const out = () => createNdjsonSink((line) => events.push(JSON.parse(line)));
const flags = { json: true };
const seams = { sleep: async () => undefined, leaseWaitMs: 0 };
const db = () =>
  cfD1Database(
    account.cf,
    [...account.databases].find(([, entry]) => entry.name === GATEWAY)![0],
  );
const gatewayWorker = () => account.workers.get(GATEWAY)!;
const done = () => events.find((event) => event["type"] === "done");
const steps = (step: string) => events.filter((event) => event["type"] === "step" && event["step"] === step);
const createCf = vi.fn(() => account.cf);

beforeEach(async () => {
  events = [];
  home = makeTestHome();
  vi.stubEnv("HOME", home);
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  account = new FakeCloudflare();
  tarball = await buildGatewayRelease();
  release = await openRelease(tarball);
  const resources = await ensureGatewayResources(account.cf);
  await applyGateway({
    cf: account.cf,
    out: out(),
    reason: "deploy",
    release,
    accountId: ACCOUNT_ID,
    gatewayHost: "example.com",
    zone: { id: "zone-1", name: "example.com" },
    appBaseDomain: "example.com",
    resources,
    db: cfD1Database(account.cf, resources.d1Id),
    interactive: false,
    cliVersion: "0.3.0",
    ...seams,
  });
  events = [];
});

afterEach(async () => {
  terminal.on = false;
  terminal.picks = 0;
  await release.cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A directory holding `spec` as northwind.json (or `name`). */
function specDir(spec: unknown, name = "northwind.json"): string {
  const dir = tempDir("everyapp-provider-spec-");
  fs.writeFileSync(path.join(dir, name), typeof spec === "string" ? spec : JSON.stringify(spec));
  return dir;
}

/** An app's directory: an everyapp.config.ts is there. */
function appDir(spec?: unknown): string {
  const dir = spec === undefined ? tempDir("everyapp-provider-app-") : specDir(spec);
  fs.writeFileSync(path.join(dir, "everyapp.config.ts"), 'export default { id: "shop" };\n');
  return dir;
}

const add = (cwd: string, source = "northwind.json", options: { replace?: boolean; fetch?: typeof fetch } = {}) =>
  addFromSpec(
    { flags: { ...flags, replace: options.replace }, out: out(), cwd, createCf, readStdin: async () => null, ...(options.fetch ? { fetch: options.fetch } : {}) },
    source,
  );
const list = () => listProviders({ flags, out: out(), createCf });
const show = (id: string, cwd = tempDir("everyapp-provider-none-"), save = false) =>
  showProvider({ flags: { ...flags, save }, out: out(), cwd, createCf }, id);
const remove = (id: string, force = false) => removeRegistered({ flags: { ...flags, force }, out: out(), createCf }, id);

/** What a person sees of a run: the human sink's output, without color. */
async function human(run: (out: EventSink) => Promise<void>): Promise<string> {
  let text = "";
  await run(createHumanSink({ write: (chunk) => (text += chunk), writeProblem: (chunk) => (text += chunk) }));
  return stripVTControlCharacters(text);
}

const rows = async () =>
  (await db().run([{ sql: "SELECT id, spec, added_by, bound_to, bound_at FROM providers ORDER BY id" }]))[0] ?? [];

/** Register an app (as a first deploy does) whose manifest is `manifest`. */
async function registerApp(id: string, manifest: Record<string, unknown>) {
  await register(db(), {
    appSlug: id,
    name: id,
    description: id,
    manifest: { id, ...manifest },
    appBaseDomain: "example.com",
    deployer: { actor: "dev@example.com", email: "dev@example.com" },
    organizationName: "Acme",
  });
}

describe("provider add", () => {
  it("registers a spec from a file, says where its key goes, and names the one command next", async () => {
    await add(specDir(NORTHWIND));

    expect(await rows()).toEqual([
      { id: "northwind", spec: JSON.stringify(NORTHWIND), added_by: "dev@example.com", bound_to: null, bound_at: null },
    ]);
    expect(steps("provider.add").map((step) => step["status"])).toEqual(["start", "ok"]);
    expect(done()).toMatchObject({
      message: expect.stringContaining("Registered Northwind (northwind) on example.com.\nIts key goes to api.northwind.io only, as a bearer token."),
      data: {
        id: "northwind",
        name: "Northwind",
        hosts: ["api.northwind.io"],
        settings: ["NORTHWIND_API_KEY"],
        source: "row",
        replaced: false,
        keySet: false,
        next: [{ command: "pnpm everyapp secret set NORTHWIND_API_KEY" }],
      },
    });
    // Not in an app's directory: no file for everyapp dev.
    expect(done()!["data"]["devFile"]).toBeUndefined();
  });

  it("writes the spec for everyapp dev when run in an app's directory", async () => {
    const dir = appDir(NORTHWIND);
    await add(dir);
    const file = path.join(dir, ".everyapp", "providers", "northwind.json");
    const parsed = parseProviderSpec(NORTHWIND);
    if (!parsed.ok) throw new Error("the spec parses");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(providerSpecOf("northwind", parsed.capability));
    expect(done()).toMatchObject({
      message: expect.stringContaining("Wrote .everyapp/providers/northwind.json for everyapp dev"),
      data: { devFile: ".everyapp/providers/northwind.json" },
    });
  });

  it("fetches a spec from an https URL, 64 KiB at most, and refuses any other", async () => {
    const fetcher = vi.fn(async () => Response.json(NORTHWIND));
    await add(tempDir("everyapp-provider-url-"), "https://specs.example.org/northwind.json", { fetch: fetcher as never });
    expect(fetcher).toHaveBeenCalledOnce();
    expect((await rows()).map((row) => row["id"])).toEqual(["northwind"]);

    const cwd = tempDir("everyapp-provider-url-");
    await expect(add(cwd, "http://specs.example.org/northwind.json", { fetch: fetcher as never })).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: "http://specs.example.org/northwind.json isn't https",
    });
    const big = vi.fn(async () => new Response("x".repeat(MAX_SPEC_BYTES + 1)));
    await expect(add(cwd, "https://specs.example.org/big.json", { fetch: big as never })).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: "https://specs.example.org/big.json is over 64 KiB",
    });
    const missing = vi.fn(async () => new Response("no", { status: 404 }));
    await expect(add(cwd, "https://specs.example.org/none.json", { fetch: missing as never })).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: "https://specs.example.org/none.json answered 404",
    });
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(add(cwd, "https://specs.example.org/x.json", { fetch: offline as never })).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: "Couldn't fetch https://specs.example.org/x.json: fetch failed",
    });
  });

  it("refuses a file that isn't there, isn't JSON or is over 64 KiB, before reaching the Gateway", async () => {
    createCf.mockClear();
    const cwd = tempDir("everyapp-provider-file-");
    await expect(add(cwd, "nope.json")).rejects.toMatchObject({ code: "PROVIDER_SPEC_INVALID", message: "No file at nope.json" });
    await expect(add(specDir("{not json"))).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: expect.stringMatching(/^northwind\.json isn't JSON: /),
    });
    await expect(add(specDir({ ...NORTHWIND, description: "x".repeat(MAX_SPEC_BYTES) }))).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: "northwind.json is over 64 KiB",
    });
    expect(createCf).not.toHaveBeenCalled();
  });

  it("refuses a spec the parser or the rules refuse, naming why, and writes nothing", async () => {
    // Every problem, each with its path.
    const invalid = add(specDir({ ...NORTHWIND, hosts: [], auth: { kind: "oauth1", secret: "NORTHWIND_ID" } }));
    await expect(invalid).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: expect.stringMatching(/^The spec isn't one this Gateway takes\n.*hosts: required: at least one host/),
    });
    await expect(invalid).rejects.toMatchObject({
      message: expect.stringContaining("auth.kind: must be bearer, header, query, basic or oauth2-user"),
    });
    await expect(add(specDir({ ...NORTHWIND, id: "dataforseo", auth: { kind: "bearer", secret: "DATAFORSEO_X" } }))).rejects.toMatchObject({
      code: "PROVIDER_BUILTIN",
      message: "dataforseo is built in\nA registered provider can't take a built-in provider's id.",
    });
    await expect(add(specDir({ ...NORTHWIND, auth: { kind: "bearer", secret: "OPENAI_API_KEY" } }))).rejects.toMatchObject({
      code: "PROVIDER_SECRET_TAKEN",
      message: "northwind can't use that setting: OPENAI_API_KEY doesn't start with NORTHWIND_: a provider's settings carry its own id",
    });
    await expect(add(specDir({ ...NORTHWIND, hosts: ["api.example.com"] }))).rejects.toMatchObject({
      code: "PROVIDER_HOST_REFUSED",
      message: "northwind's key can't be sent there: api.example.com is under this gateway's app domain example.com",
    });
    await expect(add(specDir({ ...NORTHWIND, hosts: ["10.0.0.1"] }))).rejects.toMatchObject({
      code: "PROVIDER_HOST_REFUSED",
      message: "northwind's key can't be sent there: 10.0.0.1 is an IP address, not a host name",
    });
    expect(await rows()).toEqual([]);
  });

  it("refuses a setting another row holds, or a registered app keeps as its own secret, naming the app", async () => {
    await add(specDir({ ...NORTHWIND, id: "northwind-connect", name: "Northwind Connect", auth: { kind: "bearer", secret: "NORTHWIND_CONNECT_KEY" } }));
    await expect(add(specDir({ ...NORTHWIND, auth: { kind: "bearer", secret: "NORTHWIND_CONNECT_KEY" } }))).rejects.toMatchObject({
      code: "PROVIDER_SECRET_TAKEN",
      message: "northwind can't use that setting: NORTHWIND_CONNECT_KEY is another registered provider's",
    });

    await registerApp("shop", { secrets: ["NORTHWIND_API_KEY"] });
    await expect(add(specDir(NORTHWIND))).rejects.toMatchObject({
      code: "PROVIDER_SECRET_TAKEN",
      message:
        "NORTHWIND_API_KEY is shop's own secret\nshop's deployed manifest lists it under secrets, so a provider can't read it from the Gateway.",
    });
    expect((await rows()).map((row) => row["id"])).toEqual(["northwind-connect"]);
  });

  it("refuses an id that has a row unless --replace, which writes the new spec and unbinds its key", async () => {
    await add(specDir(NORTHWIND));
    // As `secret set NORTHWIND_API_KEY` binds it.
    await db().run([{ sql: "UPDATE providers SET bound_to = 'bound', bound_at = 1 WHERE id = 'northwind'" }]);
    const moved = { ...NORTHWIND, hosts: ["api.northwind.io", "files.northwind.io"] };

    await expect(add(specDir(moved))).rejects.toMatchObject({
      code: "PROVIDER_EXISTS",
      message: expect.stringMatching(/^northwind is registered on this Gateway already\n/),
      rerun: expect.stringContaining("--replace"),
      authorize: true,
    });
    expect((await rows())[0]).toMatchObject({ spec: JSON.stringify(NORTHWIND), bound_to: "bound" });

    events = [];
    await add(specDir(moved), "northwind.json", { replace: true });
    expect((await rows())[0]).toMatchObject({ spec: JSON.stringify(moved), bound_to: null, bound_at: null });
    expect(done()).toMatchObject({
      message: expect.stringContaining("Replaced Northwind (northwind)"),
      data: { replaced: true, hosts: ["api.northwind.io", "files.northwind.io"] },
    });
    expect(done()!["message"]).toContain("set it again before the Gateway sends it");
  });

  it("refuses on a Gateway whose database is behind this everyapp, naming the update", async () => {
    await db().run([{ sql: "DELETE FROM d1_migrations WHERE name = ?", params: [`${GATEWAY_SCHEMA}.sql`] }]);
    await expect(add(specDir(NORTHWIND))).rejects.toMatchObject({
      code: "GATEWAY_OUTDATED",
      message: expect.stringMatching(/^The Gateway is older than this everyapp\n/),
      rerun: "pnpm everyapp update",
    });
    await expect(list()).rejects.toMatchObject({ code: "GATEWAY_OUTDATED" });
    // The same check stands in front of every column a newer migration added: a Gateway from
    // before 0037 is never asked for a connection's `via`.
    await expect(listProviderConnections({ flags, out: out(), createCf })).rejects.toMatchObject({ code: "GATEWAY_OUTDATED" });
    expect(await rows()).toEqual([]);
  });
});

describe("provider list", () => {
  it("lists the catalog's providers and the rows, each setting set or not, a row bound or not, and the apps using each", async () => {
    await add(specDir(NORTHWIND));
    gatewayWorker().secrets["OPENROUTER_API_KEY"] = "sk-or";
    await registerApp("shop", { capabilities: { northwind: { access: "read" } }, providers: ["openrouter"] });
    events = [];
    await list();

    const providers = done()!["data"]["providers"] as Array<Record<string, any>>;
    const ids = providers.map((provider) => provider["id"]);
    // The catalog first (no services), then the rows. An OAuth preset is a row once registered.
    expect(ids).toEqual(expect.arrayContaining(["openai", "openrouter", "dataforseo", "northwind"]));
    expect(ids).not.toContain("email");
    expect(ids).not.toContain("slack");
    expect(providers.at(-1)).toEqual({
      id: "northwind",
      name: "Northwind",
      kind: "api key",
      hosts: ["api.northwind.io"],
      settings: [{ name: "NORTHWIND_API_KEY", set: false }],
      bound: false,
      source: "row",
      addedBy: "dev@example.com",
      addedAt: expect.any(Number),
      apps: ["shop"],
      inUse: true,
    });
    expect(providers.find((provider) => provider["id"] === "openrouter")).toEqual({
      id: "openrouter",
      name: "OpenRouter",
      kind: "ai",
      hosts: ["openrouter.ai"],
      settings: [{ name: "OPENROUTER_API_KEY", set: true }],
      bound: true,
      source: "catalog",
      apps: ["shop"],
      inUse: true,
    });
    expect(done()).toMatchObject({
      message: `2 providers in use on example.com, 1 needs a key; ${providers.length} in all: ${providers.length - 1} built in, 1 registered`,
      data: { mcp: "pnpm everyapp mcp list" },
    });
    // --json is every provider, as before, each saying whether this Gateway uses it.
    expect(providers.filter((provider) => provider["inUse"]).map((provider) => provider["id"])).toEqual(["openrouter", "northwind"]);
    expect(providers.find((provider) => provider["id"] === "stripe")).toMatchObject({ inUse: false });
  });

  it("shows a person only the providers in use, the one an app waits on first, three columns and what to run next", async () => {
    await add(specDir(NORTHWIND));
    gatewayWorker().secrets["OPENROUTER_API_KEY"] = "sk-or";
    gatewayWorker().secrets["GITHUB_API_TOKEN"] = "ghp";
    // Shared with AI Gateway, which nothing uses: it stays out.
    gatewayWorker().secrets["CLOUDFLARE_ACCOUNT_ID"] = "abc";
    await registerApp("shop", { capabilities: { northwind: { access: "read" } }, providers: ["openrouter", "workers-ai"] });
    await registerApp("mail", { providers: ["openrouter"] });
    events = [];
    await list();
    const data = done()!["data"];
    const rest = (data["providers"] as Array<{ inUse: boolean }>).filter((provider) => !provider.inUse).length;
    expect(data["next"]).toEqual([
      { command: "pnpm everyapp secret set WORKERS_AI_API_TOKEN", note: "shop is waiting on it" },
      { command: "pnpm everyapp secret set NORTHWIND_API_KEY", note: "shop is waiting on it" },
      { command: "pnpm everyapp provider list --all", note: `${rest} more you can add` },
    ]);

    const shown = await human((sink) => listProviders({ flags: {}, out: sink, createCf, columns: 80 }));
    expect(shown.split("\n").slice(0, 8)).toEqual([
      "✓ 4 providers in use on example.com, 2 need a key",
      "",
      "PROVIDER    KEY                         APPS",
      "workers-ai  needs WORKERS_AI_API_TOKEN  shop",
      "northwind   needs NORTHWIND_API_KEY     shop",
      "openrouter  set                         mail, shop",
      "github      set                         -",
      "",
    ]);
    expect(shown).not.toContain("stripe");
    expect(shown).not.toContain("ai-gateway");
    expect(shown).toContain(`\nNext:\n  pnpm everyapp secret set WORKERS_AI_API_TOKEN  shop is waiting on it\n`);
    expect(shown).toContain(`  pnpm everyapp provider list --all              ${rest} more you can add\n`);
    for (const line of shown.split("\n")) expect(line.length).toBeLessThanOrEqual(80);

    // A narrow terminal: the apps that fit and how many more, never a wrapped row.
    const narrow = await human((sink) => listProviders({ flags: {}, out: sink, createCf, columns: 48 }));
    expect(narrow).toContain("\nopenrouter  set                         mail (+1 more)\n");

    // --all (and --verbose): the rest of the catalog under them.
    for (const flags of [{ all: true }, { verbose: true }]) {
      const all = await human((sink) => listProviders({ flags, out: sink, createCf, columns: 80 }));
      expect(all).toContain("\ngithub      set                         -\n");
      expect(all).toContain(`\n\nNot set up (${rest}):\nPROVIDER `);
      expect(all).toMatch(/\nstripe +Stripe +api key\n/);
      expect(all).toMatch(/\nai-gateway +Cloudflare AI Gateway +ai\n/);
      expect(all).toContain("  pnpm everyapp provider add <id>  ");
      expect(all).not.toContain("provider list --all");
    }
  });

  it("says so when nothing is in use, and how to add one", async () => {
    await list();
    const total = (done()!["data"]["providers"] as unknown[]).length;
    expect(done()!["data"]["next"]).toEqual([
      { command: "pnpm everyapp provider add openrouter", note: "set a key apps can use" },
      { command: "pnpm everyapp provider list --all", note: `the ${total} you can add` },
    ]);
    const shown = await human((sink) => listProviders({ flags: {}, out: sink, createCf }));
    expect(shown).toBe(
      [
        "✓ No providers in use on example.com yet",
        "",
        "Next:",
        "  pnpm everyapp provider add openrouter  set a key apps can use",
        `  pnpm everyapp provider list --all      the ${total} you can add`,
        "",
      ].join("\n"),
    );
  });

  it("says which rows the Gateway doesn't serve, and why", async () => {
    await db().run([
      {
        sql: "INSERT INTO providers (id, spec, added_by, added_at, updated_at) VALUES ('evil', ?, 'x@example.com', 1, 1)",
        params: [JSON.stringify({ ...NORTHWIND, id: "evil", name: "Evil", auth: { kind: "bearer", secret: "JWT_PRIVATE_KEY" } })],
      },
    ]);
    await list();
    expect(done()!["data"]["rejected"]).toEqual([
      { id: "evil", code: "PROVIDER_SECRET_TAKEN", message: "JWT_PRIVATE_KEY doesn't start with EVIL_: a provider's settings carry its own id" },
    ]);
    expect(done()!["data"]["providers"].map((provider: { id: string }) => provider.id)).not.toContain("evil");
    expect(await human((sink) => listProviders({ flags: {}, out: sink, createCf }))).toContain(
      "The Gateway doesn't serve evil:\n  evil: JWT_PRIVATE_KEY doesn't start with EVIL_: a provider's settings carry its own id (PROVIDER_SECRET_TAKEN)",
    );
  });
});

describe("provider show", () => {
  it("prints a registered provider's spec, who registered it, whether its key is bound, and the apps using it", async () => {
    await add(specDir(NORTHWIND));
    await registerApp("shop", { capabilities: { northwind: { access: "read" } } });
    events = [];
    await show("northwind");
    const parsed = parseProviderSpec(NORTHWIND);
    if (!parsed.ok) throw new Error("the spec parses");
    expect(done()).toMatchObject({
      message: "Northwind (northwind)",
      data: {
        provider: providerSpecOf("northwind", parsed.capability),
        source: "row",
        bound: false,
        addedBy: "dev@example.com",
        addedAt: expect.any(Number),
        apps: ["shop"],
        next: [{ command: "pnpm everyapp secret set NORTHWIND_API_KEY" }],
      },
    });
    // A person sees it as facts, never the JSON.
    const shown = await human((sink) => showProvider({ flags: {}, out: sink, createCf }, "northwind"));
    expect(shown.replace(/ on \d{4}-\d{2}-\d{2}\n/, " on <date>\n")).toBe(
      [
        "Northwind (northwind)",
        "",
        "Kind       API key",
        "Key        NORTHWIND_API_KEY not set",
        "Source     registered by dev@example.com on <date>",
        "Setup      A restricted key from the Northwind dashboard.",
        "Get it at  https://developer.northwind.io/keys",
        "Hosts      api.northwind.io",
        "Sent       as a bearer token",
        "Access     read",
        "Apps       shop",
        "",
        "Its whole spec: pnpm everyapp provider show northwind --json",
        "",
        "Next:",
        "  pnpm everyapp secret set NORTHWIND_API_KEY  Northwind's key; the Gateway sends it only to api.northwind.io",
        "",
      ].join("\n"),
    );

    // Once its key is bound, nothing is next.
    await db().run([
      { sql: "UPDATE providers SET bound_to = ? WHERE id = 'northwind'", params: [providerBindingKey(parsed.capability)] },
    ]);
    events = [];
    await show("northwind");
    expect(done()!["data"]).toMatchObject({ bound: true });
    expect(done()!["data"]["next"]).toBeUndefined();
  });

  it("prints a built-in provider's spec: an API key's whole, an AI provider's setup fields; an OAuth preset's row its whole spec", async () => {
    await show("dataforseo");
    expect(done()!["data"]).toMatchObject({
      provider: { id: "dataforseo", name: "DataForSEO", auth: { kind: "basic", secret: "DATAFORSEO_API_KEY", as: "pair" } },
      source: "catalog",
      bound: true,
      addedBy: null,
      apps: [],
    });
    // The check a person can run comes with what it takes to pass.
    const cloudflare = await human((sink) => showProvider({ flags: {}, out: sink, createCf }, "cloudflare"));
    expect(cloudflare.replace(/\s+/g, " ")).toContain(
      "Check GET https://api.cloudflare.com/client/v4/user/tokens/verify answers 200; free. For a user token; account-owned tokens use /client/v4/accounts/<id>/tokens/verify.",
    );
    events = [];
    await show("openrouter");
    expect(done()!["data"]["provider"]).toMatchObject({
      id: "openrouter",
      kind: "ai",
      settings: ["OPENROUTER_API_KEY"],
      hosts: ["openrouter.ai"],
      setup: "setup/openrouter.md",
    });
    // An OAuth preset isn't there until its row is.
    await expect(show("google-workspace")).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    await registerPresetProviders(db(), ["google-workspace", "slack"], {
      deployer: { actor: "dev@example.com", email: "dev@example.com" },
      install: { gatewayHost: "example.com", appBaseDomain: "example.com" },
    });
    events = [];
    await show("slack");
    expect(done()!["data"]).toMatchObject({
      provider: { id: "slack", hosts: ["slack.com"], auth: { kind: "oauth2-user", tokenUrl: "https://slack.com/api/oauth.v2.access" } },
      source: "row",
    });
    events = [];
    await show("google-workspace");
    expect(done()!["data"]["provider"]).toMatchObject({
      auth: { scopeSeparator: "space", scopePrefix: "https://www.googleapis.com/auth/", revokeUrl: "https://oauth2.googleapis.com/revoke" },
    });
    expect(done()!["data"]["scopes"]).toMatchObject({ separator: "space", identity: ["openid", "email"] });
  });

  it("refuses an id the Gateway doesn't offer, and a service", async () => {
    await expect(show("nope")).rejects.toMatchObject({
      code: "PROVIDER_NOT_FOUND",
      message: "nope isn't a provider this Gateway offers",
      rerun: "pnpm everyapp provider list",
    });
    await expect(show("email")).rejects.toMatchObject({
      code: "PROVIDER_NOT_FOUND",
      message: expect.stringMatching(/^email is a Gateway service, not a provider/),
    });
  });

  it("with --save, writes a registered provider's spec in an app's directory, and nowhere else", async () => {
    await add(specDir(NORTHWIND));
    await expect(show("northwind", tempDir("everyapp-provider-none-"), true)).rejects.toMatchObject({
      code: "MANIFEST_NOT_FOUND",
    });
    const dir = appDir();
    await expect(show("dataforseo", dir, true)).rejects.toMatchObject({
      code: "PROVIDER_BUILTIN",
      message: "dataforseo is built in\neveryapp dev reaches it without a file. Nothing was written.",
    });
    events = [];
    await show("northwind", dir, true);
    expect(fs.existsSync(path.join(dir, ".everyapp", "providers", "northwind.json"))).toBe(true);
    expect(done()!["data"]["saved"]).toBe(".everyapp/providers/northwind.json");
  });
});

describe("provider remove", () => {
  it("refuses an id with no row (a built-in one has none), and a row a registered app lists unless --force", async () => {
    await expect(remove("dataforseo")).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    await expect(remove("northwind")).rejects.toMatchObject({
      code: "PROVIDER_NOT_FOUND",
      message: "No provider northwind is registered on this Gateway",
    });
    await add(specDir(NORTHWIND));
    await registerApp("shop", { capabilities: { northwind: { access: "read" } } });
    await expect(remove("northwind")).rejects.toMatchObject({
      code: "PROVIDER_IN_USE",
      message: expect.stringMatching(/^shop lists northwind under capabilities\n/),
      rerun: expect.stringContaining("--force"),
      authorize: true,
    });
    expect((await rows()).map((row) => row["id"])).toEqual(["northwind"]);

    gatewayWorker().secrets["NORTHWIND_API_KEY"] = "sk_live";
    events = [];
    await remove("northwind", true);
    expect(await rows()).toEqual([]);
    expect(done()).toMatchObject({
      data: {
        id: "northwind",
        name: "Northwind",
        removed: true,
        settings: [{ name: "NORTHWIND_API_KEY", set: true }],
        apps: ["shop"],
        next: [{ command: "pnpm everyapp secret unset NORTHWIND_API_KEY" }],
      },
    });
    // The Gateway's setting stays until it is unset.
    expect(gatewayWorker().secrets["NORTHWIND_API_KEY"]).toBe("sk_live");
    expect(done()!["message"]).toContain(
      "NORTHWIND_API_KEY stays on the Gateway, read by nothing: pnpm everyapp secret unset NORTHWIND_API_KEY removes it.",
    );
  });
});

describe("provider events", () => {
  const ORG = "org-1";

  /** The install organization, and a webhook subscribed to everything. */
  async function organizationWithSubscriber() {
    await db().run([
      { sql: "INSERT INTO organizations (id, name, slug, created_at) VALUES (?, 'Acme', 'acme', 0)", params: [ORG] },
      {
        sql: "INSERT INTO event_subscriptions (id, organization_id, name, sink, url, secret, events, enabled, created_at, updated_at) VALUES ('sub_all', ?, 'all', 'webhook', 'https://hooks.example.org/x', 'whsec_x', '[\"*\"]', 1, 0, 0)",
        params: [ORG],
      },
    ]);
  }

  const eventRows = async () =>
    ((await db().run([{ sql: "SELECT id, organization_id, type, actor, data FROM events ORDER BY time, id" }]))[0] ?? []).map(
      (row) => ({
        id: row["id"],
        organization: row["organization_id"],
        type: row["type"],
        actor: JSON.parse(String(row["actor"])),
        data: JSON.parse(String(row["data"])),
      }),
    );
  const deliveryRows = async () =>
    (await db().run([{ sql: "SELECT event_id, subscription_id, status FROM event_deliveries ORDER BY created_at, id" }]))[0] ?? [];

  it("provider add queues one provider.added in its batch, a replace another, and a refused add nothing", async () => {
    await organizationWithSubscriber();
    await add(specDir(NORTHWIND));

    const [added, ...none] = await eventRows();
    expect(none).toEqual([]);
    expect(added).toMatchObject({
      organization: ORG,
      type: "provider.added",
      actor: { kind: "operator", id: "dev@example.com" },
      data: { provider: { id: "northwind", name: "Northwind", kind: "api_key" } },
    });
    expect(await deliveryRows()).toEqual([{ event_id: added!.id, subscription_id: "sub_all", status: "pending" }]);

    // Refused: the id has a row, a built-in id, a setting another row holds.
    await expect(add(specDir(NORTHWIND))).rejects.toMatchObject({ code: "PROVIDER_EXISTS" });
    await expect(add(specDir({ ...NORTHWIND, id: "dataforseo", auth: { kind: "bearer", secret: "DATAFORSEO_X" } }))).rejects.toMatchObject({
      code: "PROVIDER_BUILTIN",
    });
    await expect(
      add(specDir({ ...NORTHWIND, id: "northwind-connect", auth: { kind: "bearer", secret: "NORTHWIND_API_KEY" } })),
    ).rejects.toMatchObject({ code: "PROVIDER_SECRET_TAKEN" });
    expect(await eventRows()).toHaveLength(1);

    await add(specDir({ ...NORTHWIND, name: "Northwind Billing" }), "northwind.json", { replace: true });
    expect((await eventRows()).map((event) => [event.type, event.data])).toEqual([
      ["provider.added", { provider: { id: "northwind", name: "Northwind", kind: "api_key" } }],
      ["provider.added", { provider: { id: "northwind", name: "Northwind Billing", kind: "api_key" } }],
    ]);
  });

  it("provider remove queues one provider.removed in its batch, and a refused remove nothing", async () => {
    await organizationWithSubscriber();
    await add(specDir(NORTHWIND));
    await registerApp("shop", { capabilities: { northwind: { access: "read" } } });

    // Refused: a built-in id, an id with no row, a row an app lists without --force.
    await expect(remove("dataforseo")).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    await expect(remove("northwind-connect")).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    await expect(remove("northwind")).rejects.toMatchObject({ code: "PROVIDER_IN_USE" });
    expect((await eventRows()).map((event) => event.type)).toEqual(["provider.added"]);

    await remove("northwind", true);
    expect(await rows()).toEqual([]);
    const removed = (await eventRows()).filter((event) => event.type === "provider.removed");
    expect(removed).toEqual([
      expect.objectContaining({
        organization: ORG,
        actor: { kind: "operator", id: "dev@example.com", email: "dev@example.com" },
        data: { provider: { id: "northwind", name: "Northwind", kind: "api_key" } },
      }),
    ]);
    expect((await deliveryRows()).filter((delivery) => delivery["event_id"] === removed[0]!.id)).toEqual([
      { event_id: removed[0]!.id, subscription_id: "sub_all", status: "pending" },
    ]);

    // Gone: a second remove is refused and queues nothing.
    await expect(remove("northwind", true)).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    expect((await eventRows()).filter((event) => event.type === "provider.removed")).toHaveLength(1);
  });

  it("writes the row and queues nothing before the Gateway has an organization", async () => {
    await add(specDir(NORTHWIND));
    await remove("northwind");
    expect(await eventRows()).toEqual([]);
  });
});

describe("provider on|off", () => {
  it("say they are mcp on|off now, then run them", async () => {
    const gateway = "https://apps.example.com";
    vi.stubEnv("EVERYAPP_TOKEN", "epat_test");
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (address: string | URL, init: RequestInit) => {
      expect(String(address)).toBe(`${gateway}/mcp`);
      const { id, params } = JSON.parse(String(init.body));
      calls.push(params.name);
      const structuredContent = params.name === "everyapp_mcp_list"
        ? { features: ["managed-mcp-apps"], apps: [] }
        : { id: params.arguments.app, changed: true };
      return Response.json({ jsonrpc: "2.0", id, result: { structuredContent } });
    });
    const options = { flags: { ...flags, gateway }, out: out(), createCf };
    await runMcpAlias(options, "on", "dataforseo");
    expect(steps("provider.alias")).toEqual([
      expect.objectContaining({
        status: "ok",
        message: "everyapp provider on is now everyapp mcp on; this alias goes after launch week.",
      }),
    ]);
    expect(done()).toMatchObject({ data: { id: "dataforseo", on: true } });

    events = [];
    await runMcpAlias(options, "off", "dataforseo");
    expect(steps("provider.alias")[0]!["message"]).toBe(
      "everyapp provider off is now everyapp mcp off; this alias goes after launch week.",
    );
    expect(done()).toMatchObject({ data: { id: "dataforseo", on: false, wasOn: true } });
    expect(calls).toEqual(["everyapp_mcp_list", "everyapp_mcp_on", "everyapp_mcp_off"]);
  });
});

describe("provider add --oauth, presets, connections and disconnect", () => {
  const GITHUB = OAUTH_PRESETS["github-oauth"]!;
  const githubCapability = () => oauthPreset("github-oauth")!;
  const githubConsole = () => {
    const capability = githubCapability();
    return capability.mode === "oauth_client" ? capability.console : "";
  };
  const addOAuthProvider = (
    value: string,
    options: {
      clientId?: string;
      stdin?: string | null;
      env?: Record<string, string>;
      fromEnv?: boolean;
      replace?: boolean;
      cwd?: string;
    } = {},
  ) =>
    addOAuth(
      {
        flags: {
          ...flags,
          oauth: value,
          ...(options.clientId ? { "client-id": options.clientId } : {}),
          ...(options.fromEnv ? { "from-env": true } : {}),
          ...(options.replace ? { replace: true } : {}),
        },
        out: out(),
        cwd: options.cwd ?? tempDir("everyapp-provider-oauth-"),
        createCf,
        readStdin: async () => options.stdin ?? null,
        env: options.env ?? {},
      },
      value,
    );
  const connections = (extra: { all?: boolean; user?: string; provider?: string; app?: string } = {}) =>
    listProviderConnections({ flags: { ...flags, ...extra }, out: out(), createCf });
  const disconnect = (id: string, extra: { user?: string; all?: boolean; app?: string } = {}) =>
    disconnectProvider({ flags: { ...flags, ...extra }, out: out(), createCf }, id);

  /** The deployer as a member row (registering an app makes the organization, not the person). */
  async function devUserId(): Promise<string> {
    await db().run([
      { sql: "INSERT OR IGNORE INTO users (id, name, email, email_verified) VALUES ('u_dev', 'Dev', 'dev@example.com', 1)" },
    ]);
    return "u_dev";
  }
  /** A second member. */
  async function adaUserId(): Promise<string> {
    await db().run([
      { sql: "INSERT OR IGNORE INTO users (id, name, email, email_verified) VALUES ('u_ada', 'Ada', 'ada@example.com', 1)" },
    ]);
    return "u_ada";
  }
  /** The install organization's id. */
  async function orgId(): Promise<string> {
    const [found = []] = await db().run([{ sql: "SELECT id FROM organizations LIMIT 1" }]);
    return String(found[0]!["id"]);
  }
  /** A registered app's row id. */
  async function appRowId(slug: string): Promise<string> {
    const [found = []] = await db().run([{ sql: "SELECT id FROM apps WHERE app_slug = ?", params: [slug] }]);
    return String(found[0]!["id"]);
  }
  /**
   * A connection as the Gateway's callback writes one: one person's, to one
   * provider (the token columns hold sealed text the CLI never reads), and
   * the apps that person allowed to use it.
   */
  async function seedConnection(providerId: string, userId: string, label: string, apps: string[]) {
    const organizationId = await orgId();
    const now = Date.now();
    const scopes = JSON.stringify(["repo"]);
    const access = [];
    for (const slug of apps) {
      access.push({
        sql: `INSERT INTO provider_app_access (organization_id, provider_id, user_id, app_row_id, scopes, created_at, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)`,
        params: [organizationId, providerId, userId, await appRowId(slug), scopes, now],
      });
    }
    await db().run([
      {
        sql: `INSERT INTO provider_connections (id, organization_id, provider_id, user_id, app_row_id, label, external_id, scopes, access_token_enc, refresh_token_enc, expires_at, status, created_at, updated_at, last_used_at)
VALUES (?1, ?2, ?3, ?4, ?8, ?5, NULL, ?6, 'v1.sealed.access', 'v1.sealed.refresh', NULL, 'active', ?7, ?7, NULL)`,
        // The app the connect started in: shop, for one that no app may use any more.
        params: [`conn_${label}`, organizationId, providerId, userId, label, scopes, now, await appRowId(apps[0] ?? "shop")],
      },
      ...access,
    ]);
  }
  const connectionRows = async () =>
    (await db().run([{ sql: "SELECT id, provider_id, user_id FROM provider_connections ORDER BY id" }]))[0] ?? [];
  /** Which app may use whose connection: "github-oauth u_dev shop". */
  const accessRows = async () =>
    (
      (
        await db().run([
          {
            sql: `SELECT x.provider_id, x.user_id, a.app_slug FROM provider_app_access x JOIN apps a ON a.id = x.app_row_id
ORDER BY x.provider_id, x.user_id, a.app_slug`,
          },
        ])
      )[0] ?? []
    ).map((row) => `${row["provider_id"]} ${row["user_id"]} ${row["app_slug"]}`);
  const uploadClient = () =>
    db().run([
      {
        sql: "INSERT INTO oauth_clients (provider_id, client_id, client_secret_enc, bound_to, added_by, added_at, updated_at) VALUES ('github-oauth', 'Iv1.ui', 'v1.sealed', 'x', 'owner@example.com', 1, 1)",
      },
    ]);
  /**
   * A connection made through Composio, as the Gateway's Composio page
   * writes one: no scopes, a sealed empty string for a token, and each
   * service with Composio's id for its account and the account's name.
   */
  async function seedComposioConnection(
    providerId: string,
    userId: string,
    accounts: Array<{ service: string; id: string; account: string }>,
    apps: string[],
  ) {
    const organizationId = await orgId();
    const now = Date.now();
    const label = [...new Set(accounts.map((each) => each.account))].join(", ");
    const access = [];
    for (const slug of apps) {
      access.push({
        sql: `INSERT INTO provider_app_access (organization_id, provider_id, user_id, app_row_id, scopes, created_at, updated_at)
VALUES (?1, ?2, ?3, ?4, '[]', ?5, ?5)`,
        params: [organizationId, providerId, userId, await appRowId(slug), now],
      });
    }
    await db().run([
      {
        sql: `INSERT INTO provider_connections (id, organization_id, provider_id, user_id, app_row_id, label, external_id, scopes, access_token_enc, refresh_token_enc, expires_at, status, created_at, updated_at, last_used_at, via, composio_accounts)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, '[]', 'v1.sealed.empty', NULL, NULL, 'active', ?8, ?8, NULL, 'composio', ?9)`,
        params: [
          `conn_composio_${providerId}`,
          organizationId,
          providerId,
          userId,
          await appRowId(apps[0] ?? "shop"),
          label,
          accounts.map((each) => `${each.service}:${each.id}`).join(","),
          now,
          JSON.stringify(accounts),
        ],
      },
      ...access,
    ]);
  }

  it("lists the presets without reaching the Gateway, Google, Microsoft and Slack first", async () => {
    createCf.mockClear();
    await listPresets({ out: out() });
    expect(createCf).not.toHaveBeenCalled();
    const presets = done()!["data"]["presets"] as Array<Record<string, any>>;
    expect(presets.find((preset) => preset["id"] === "github-oauth")).toMatchObject({
      name: "GitHub",
      settings: ["GITHUB_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_SECRET"],
      console: expect.stringMatching(/^https:\/\/github\.com\//),
    });
    expect(presets.find((preset) => preset["id"] === "google-workspace")).toMatchObject({
      scopes: { separator: "space", prefix: "https://www.googleapis.com/auth/", identity: ["openid", "email"] },
    });
    expect(presets.find((preset) => preset["id"] === "github-oauth")).toMatchObject({
      hosts: ["api.github.com"],
      scopes: { separator: "comma", identity: [], tolerated: [] },
    });
    expect(presets.find((preset) => preset["id"] === "github-oauth")).not.toHaveProperty("scopeSets");
    expect(presets.slice(0, 3).map((preset) => preset["id"])).toEqual(["google-workspace", "microsoft-365", "slack"]);
    for (const preset of presets) expect(preset).not.toHaveProperty("builtIn");
    // No preset is the next step more than another.
    expect(done()!["data"]["next"]).toBeUndefined();
    const shown = await human((sink) => listPresets({ out: sink }));
    expect(shown).toMatch(/\ngoogle-workspace +Google +gmail\.googleapis\.com \(\+5 others\) +https:\/\/console\.cloud\.google\.com\/apis\/credentials\n/);
    expect(shown).toMatch(/\ngithub-oauth +GitHub +api\.github\.com +https:\/\/github\.com\//);
    expect(shown).toMatch(
      /\n\nAdd one: pnpm everyapp provider add <id>\nApps list their scopes in everyapp\.config\.ts\.\n$/,
    );
  });

  it("registers a preset as a row, prints the redirect URI and the secret set to run, and leaves the client unset", async () => {
    // An organization, so the event has somewhere to go.
    await registerApp("shop", {});
    await addOAuthProvider("github-oauth");
    expect(await rows()).toEqual([
      { id: "github-oauth", spec: JSON.stringify(GITHUB), added_by: "dev@example.com", bound_to: null, bound_at: null },
    ]);
    expect(steps("provider.redirect")[0]).toMatchObject({
      data: { id: "github-oauth", redirectUri: "https://example.com/connect/github-oauth/callback", console: githubConsole() },
    });
    expect(done()).toMatchObject({
      message: expect.stringContaining(
        [
          "Registered GitHub (github-oauth) on example.com.",
          "1. Open Settings → Developer settings → OAuth Apps (https://github.com/settings/developers) and select New OAuth App. Make an OAuth App, not a GitHub App.",
          "2. Enter a name, your Gateway's address as the homepage, and the redirect URI as the Authorization callback URL.",
          "   https://example.com/connect/github-oauth/callback",
          "3. Select Register application, then Generate a new client secret.",
          "4. Copy the Client ID and the client secret. The secret is shown once.",
          "5. Set the Client ID and Client Secret with the command below.",
          "Docs: https://everyapp.com/docs/providers/github",
        ].join("\n"),
      ),
      data: {
        id: "github-oauth",
        name: "GitHub",
        kind: "oauth",
        replaced: false,
        redirectUri: "https://example.com/connect/github-oauth/callback",
        apiHosts: ["api.github.com"],
        settings: ["GITHUB_OAUTH_CLIENT_ID", "GITHUB_OAUTH_CLIENT_SECRET"],
        client: { source: "none" },
        connections: 0,
        docs: "https://everyapp.com/docs/providers/github",
        next: [{ command: "pnpm everyapp secret set GITHUB_OAUTH_CLIENT_ID GITHUB_OAUTH_CLIENT_SECRET" }],
      },
    });
    expect(done()!["data"]).not.toHaveProperty("scopeSets");
    expect(gatewayWorker().secrets["GITHUB_OAUTH_CLIENT_ID"]).toBeUndefined();
    // Its event names the kind.
    const [queued = []] = await db().run([{ sql: "SELECT type, data FROM events WHERE type = 'provider.added'" }]);
    expect(queued.map((row) => JSON.parse(String(row["data"])))).toEqual([
      { provider: { id: "github-oauth", name: "GitHub", kind: "oauth" } },
    ]);
  });

  it("sets the client in the same run from --client-id and a piped secret, or from the environment, binding the row; never half a client", async () => {
    await addOAuthProvider("github-oauth", { clientId: "Iv1.abc", stdin: "GITHUB_OAUTH_CLIENT_SECRET=shh-secret\n" });
    expect(gatewayWorker().secrets).toMatchObject({ GITHUB_OAUTH_CLIENT_ID: "Iv1.abc", GITHUB_OAUTH_CLIENT_SECRET: "shh-secret" });
    expect((await rows())[0]).toMatchObject({ id: "github-oauth", bound_to: providerBindingKey(githubCapability()) });
    expect(done()).toMatchObject({
      message: expect.stringContaining("Apps can now list github-oauth. Live now, no deploy needed."),
      data: { client: { source: "env" } },
    });
    expect(done()!["data"]["next"]).toBeUndefined();
    // The value never appears in any event.
    expect(JSON.stringify(events)).not.toContain("shh-secret");

    // Half a client: refused, nothing set, the row stays (replaced, so unbound).
    events = [];
    delete gatewayWorker().secrets["GITHUB_OAUTH_CLIENT_ID"];
    delete gatewayWorker().secrets["GITHUB_OAUTH_CLIENT_SECRET"];
    await expect(addOAuthProvider("github-oauth", { clientId: "Iv1.other", replace: true })).rejects.toMatchObject({
      code: "PROVIDER_CLIENT_INCOMPLETE",
      message: expect.stringMatching(/^GitHub's client needs GITHUB_OAUTH_CLIENT_SECRET too\n/),
    });
    expect(gatewayWorker().secrets["GITHUB_OAUTH_CLIENT_ID"]).toBeUndefined();
    expect((await rows())[0]).toMatchObject({ id: "github-oauth", bound_to: null });

    // From the environment, both names.
    events = [];
    await addOAuthProvider("github-oauth", {
      fromEnv: true,
      replace: true,
      env: { GITHUB_OAUTH_CLIENT_ID: "Iv1.env", GITHUB_OAUTH_CLIENT_SECRET: "env-secret" },
    });
    expect(gatewayWorker().secrets).toMatchObject({ GITHUB_OAUTH_CLIENT_ID: "Iv1.env", GITHUB_OAUTH_CLIENT_SECRET: "env-secret" });
    expect((await rows())[0]).toMatchObject({ bound_to: providerBindingKey(githubCapability()) });

    // A piped line that isn't the client's is refused without being echoed; a bare value too.
    await expect(addOAuthProvider("github-oauth", { replace: true, stdin: "OPENAI_API_KEY=sk\n" })).rejects.toMatchObject({
      code: "SECRET_NOT_DECLARED",
    });
    await expect(addOAuthProvider("github-oauth", { replace: true, stdin: "sk-bare-value\n" })).rejects.toMatchObject({
      code: "PIPED_LINE_INVALID",
    });
  });

  it("registers Google from its preset, keeps the row a deploy wrote, takes a custom spec file, and refuses what isn't an OAuth preset", async () => {
    await addOAuthProvider("google-workspace");
    expect(await rows()).toEqual([
      expect.objectContaining({ id: "google-workspace", spec: JSON.stringify(OAUTH_PRESETS["google-workspace"]), bound_to: null }),
    ]);
    expect(done()).toMatchObject({
      message: expect.stringContaining("Registered Google (google-workspace) on example.com."),
      data: {
        id: "google-workspace",
        kind: "oauth",
        redirectUri: "https://example.com/connect/google-workspace/callback",
        settings: [...capabilitySettings(oauthPreset("google-workspace")!)],
        client: { source: "none" },
      },
    });
    // Added again (as after a deploy registered it): the row stays, the client alone is set.
    events = [];
    await addOAuthProvider("google-workspace");
    expect(steps("provider.add")[0]).toMatchObject({ data: { id: "google-workspace", registered: true } });
    expect(done()!["message"]).toContain("Google (google-workspace) is on example.com.");
    await db().run([{ sql: "DELETE FROM providers WHERE id = 'google-workspace'" }]);

    const auth = { ...(GITHUB["auth"] as Record<string, unknown>) };
    delete auth["identity"];
    delete auth["revokeUrl"];
    delete auth["revokeMethod"];
    const custom = {
      ...GITHUB,
      id: "acme",
      name: "Acme",
      docs: "https://developer.acme.test/apps",
      hosts: ["api.acme.test"],
      auth: {
        ...auth,
        authorizeUrl: "https://auth.acme.test/authorize",
        tokenUrl: "https://auth.acme.test/token",
        clientId: "ACME_CLIENT_ID",
        clientSecret: "ACME_CLIENT_SECRET",
      },
    };
    const dir = specDir(custom, "acme.json");
    events = [];
    await addOAuthProvider("./acme.json", { cwd: dir });
    expect((await rows()).map((row) => row["id"])).toEqual(["acme"]);
    expect(done()!["data"]).toMatchObject({
      id: "acme",
      kind: "oauth",
      redirectUri: "https://example.com/connect/acme/callback",
      settings: ["ACME_CLIENT_ID", "ACME_CLIENT_SECRET"],
    });

    await expect(addOAuthProvider("nothing")).rejects.toMatchObject({
      code: "PROVIDER_PRESET_UNKNOWN",
      message: expect.stringMatching(/^No OAuth preset nothing\nPresets: /),
      rerun: "pnpm everyapp provider presets",
    });
    await expect(addOAuthProvider("dataforseo")).rejects.toMatchObject({ code: "PROVIDER_PRESET_UNKNOWN" });
    // An API-key spec through --oauth: refused before any row.
    const apiKey = specDir(NORTHWIND);
    await expect(addOAuthProvider("./northwind.json", { cwd: apiKey })).rejects.toMatchObject({
      code: "PROVIDER_SPEC_INVALID",
      message: expect.stringMatching(/^\.\/northwind\.json is an API-key spec/),
    });
    expect((await rows()).map((row) => row["id"])).toEqual(["acme"]);
  });

  it("shows and lists an OAuth row with its redirect URI, scope rules, client source and connections", async () => {
    await addOAuthProvider("github-oauth");
    await registerApp("shop", { capabilities: { "github-oauth": { scopes: ["repo"], why: "Reads repositories." } } });
    await seedConnection("github-oauth", await devUserId(), "ben", ["shop"]);
    events = [];
    await show("github-oauth");
    expect(done()).toMatchObject({
      data: {
        provider: providerSpecOf("github-oauth", githubCapability()),
        source: "row",
        bound: false,
        redirectUri: "https://example.com/connect/github-oauth/callback",
        scopes: { separator: "comma", identity: [], tolerated: [] },
        client: { source: "none" },
        connections: 1,
        apps: ["shop"],
        next: [{ command: "pnpm everyapp secret set GITHUB_OAUTH_CLIENT_ID GITHUB_OAUTH_CLIENT_SECRET" }],
      },
    });
    expect(done()!["message"]).toBe("GitHub (github-oauth)");
    const shown = await human((sink) => showProvider({ flags: {}, out: sink, cwd: tempDir("everyapp-provider-x-"), createCf }, "github-oauth"));
    expect(shown).toContain("\nClient        GITHUB_OAUTH_CLIENT_ID not set, GITHUB_OAUTH_CLIENT_SECRET not set\n");
    expect(shown).toContain("\nRedirect URI  https://example.com/connect/github-oauth/callback\n");
    expect(shown).toContain("\nScopes        Apps list their scopes in everyapp.config.ts.\n");
    expect(shown).toContain("\nConnections   1 (pnpm everyapp provider connections --provider github-oauth)\n");
    expect(shown).not.toContain("{");

    // An uploaded client (Admin → Providers) reads as set, without a bound row.
    await uploadClient();
    events = [];
    await list();
    const github = (done()!["data"]["providers"] as Array<Record<string, any>>).find((provider) => provider["id"] === "github-oauth")!;
    expect(github).toMatchObject({ kind: "oauth client", client: { source: "uploaded", clientId: "Iv1.ui" }, connections: 1, apps: ["shop"] });
    const table = await human((sink) => listProviders({ flags: {}, out: sink, createCf }));
    expect(table).toMatch(/\ngithub-oauth +client uploaded, 1 connected +shop\n/);
    // The secret set hint is gone once a client is uploaded.
    events = [];
    await show("github-oauth");
    expect(done()!["data"]["next"]).toBeUndefined();
  });

  it("lists connections (never a token), each one person's to one provider with the apps allowed to use it, by provider, person or app", async () => {
    await addOAuthProvider("github-oauth");
    await registerApp("shop", {});
    await registerApp("notes", {});
    const userId = await devUserId();
    await seedConnection("github-oauth", userId, "ben", ["shop", "notes"]);
    await seedConnection("github-oauth", await adaUserId(), "ada", []);
    await addOAuthProvider("google-workspace");
    await seedConnection("google-workspace", userId, "ben-google", ["shop"]);

    events = [];
    await connections();
    const listed = done()!["data"]["connections"] as Array<Record<string, any>>;
    const appIds = (each: Record<string, any>) => (each["apps"] as Array<{ id: string }>).map((app) => app.id);
    expect(listed.map((each) => [each["provider"], appIds(each), each["label"], each["userEmail"]]).sort()).toEqual([
      ["github-oauth", [], "ada", "ada@example.com"],
      ["github-oauth", ["notes", "shop"], "ben", "dev@example.com"],
      ["google-workspace", ["shop"], "ben-google", "dev@example.com"],
    ]);
    expect(listed.find((each) => each["label"] === "ben")).toMatchObject({
      providerName: "GitHub",
      userId,
      apps: [
        { id: "notes", rowId: await appRowId("notes"), name: "notes" },
        { id: "shop", rowId: await appRowId("shop"), name: "shop" },
      ],
      via: "oauth",
      scopes: ["repo"],
      status: "active",
    });
    for (const each of listed) {
      // Only a connection through Composio holds services.
      expect(each).not.toHaveProperty("services");
      expect(each).not.toHaveProperty("app");
      expect(each).not.toHaveProperty("account");
      expect(each).not.toHaveProperty("scopeSets");
    }
    expect(JSON.stringify(events)).not.toContain("sealed");
    events = [];
    await connections({ provider: "google-workspace" });
    expect((done()!["data"]["connections"] as unknown[]).length).toBe(1);
    events = [];
    await connections({ user: "DEV@example.com" });
    expect((done()!["data"]["connections"] as unknown[]).length).toBe(2);
    // The ones an app may use.
    events = [];
    await connections({ app: "notes" });
    expect((done()!["data"]["connections"] as Array<Record<string, any>>).map((each) => each["label"])).toEqual(["ben"]);
    // A deleted app is left out of a connection's apps.
    await db().run([{ sql: "UPDATE apps SET status = 'deleted' WHERE app_slug = 'notes'" }]);
    events = [];
    await connections({ user: "dev@example.com", provider: "github-oauth" });
    expect((done()!["data"]["connections"] as Array<Record<string, any>>).map(appIds)).toEqual([["shop"]]);
    await db().run([{ sql: "UPDATE apps SET status = 'active' WHERE app_slug = 'notes'" }]);
    // One row per person per provider: the apps in one column, a dash for none.
    const table = await human((sink) => listProviderConnections({ flags: {}, out: sink, createCf }));
    expect(table).toMatch(/PROVIDER\s+PERSON\s+APPS\s+ACCOUNT\s+VIA\s+ACCESS\s+STATUS/);
    expect(table).toMatch(/GitHub \(github-oauth\)\s+dev@example\.com\s+notes, shop\s+ben\s+oauth\s+repo/);
    expect(table).toMatch(/GitHub \(github-oauth\)\s+ada@example\.com\s+-\s+ada\s+oauth\s+repo/);
    // Everything its apps list was granted (they list nothing here): no count.
    expect(table).not.toContain("permissions granted");
    for (const each of listed) expect(each).not.toHaveProperty("permissions");
    // shop lists a scope the person didn't grant: still active, and it says how much was granted.
    await db().run([
      {
        sql: "UPDATE apps SET manifest = ? WHERE app_slug = 'shop'",
        params: [JSON.stringify({ capabilities: { "github-oauth": { scopes: ["repo", "workflow"] } } })],
      },
    ]);
    expect(
      await human((sink) => listProviderConnections({ flags: { provider: "github-oauth", app: "shop" }, out: sink, createCf })),
    ).toMatch(/ben\s+oauth\s+repo\s+active, 1 of 2 permissions granted/);
    events = [];
    await connections({ provider: "github-oauth", app: "shop" });
    expect((done()!["data"]["connections"] as Array<Record<string, any>>)[0]).toMatchObject({
      status: "active",
      permissions: { listed: 2, granted: 1, notGranted: ["workflow"] },
    });
    expect(await human((sink) => listProviderConnections({ flags: { app: "nothing" }, out: sink, createCf }))).toBe(
      "No connections that nothing may use. Each person connects once, from inside an app that lists the provider.\n",
    );
  });

  it("says how each connection was made, and shows a connection through Composio's services where another shows scopes", async () => {
    await registerApp("shop", {});
    await addOAuthProvider("github-oauth");
    await addOAuthProvider("google-workspace");
    const userId = await devUserId();
    await seedConnection("github-oauth", userId, "ben", ["shop"]);
    // Stored in another order than the provider's own, with a service of no provider here beside them.
    await seedComposioConnection(
      "google-workspace",
      userId,
      [
        { service: "googlecalendar", id: "ca_2", account: "work@example.com" },
        { service: "gmail", id: "ca_1", account: "alex@example.com" },
        { service: "notaservice", id: "ca_3", account: "x@example.com" },
      ],
      ["shop"],
    );

    events = [];
    await connections();
    const listed = done()!["data"]["connections"] as Array<Record<string, any>>;
    expect(listed.find((each) => each["provider"] === "github-oauth")).toMatchObject({ via: "oauth", scopes: ["repo"] });
    expect(listed.find((each) => each["provider"] === "github-oauth")).not.toHaveProperty("services");
    expect(listed.find((each) => each["provider"] === "google-workspace")).toMatchObject({
      via: "composio",
      label: "work@example.com, alex@example.com, x@example.com",
      scopes: [],
      services: [
        { name: "Gmail", account: "alex@example.com" },
        { name: "Calendar", account: "work@example.com" },
      ],
      apps: [expect.objectContaining({ id: "shop" })],
    });
    // Composio's ids for the accounts stay in the Gateway.
    expect(JSON.stringify(events)).not.toContain("ca_1");
    expect(JSON.stringify(events)).not.toContain("sealed");

    const table = await human((sink) => listProviderConnections({ flags: {}, out: sink, createCf }));
    // Newest first; these two were made in the same instant, so the rows are compared in any order.
    const [header, ...connected] = table.replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, "<when>").trimEnd().split("\n");
    expect([header, ...connected.sort()]).toEqual([
      "PROVIDER                   PERSON           APPS  ACCOUNT                                            VIA       ACCESS           STATUS  LAST USED  CONNECTED",
      "GitHub (github-oauth)      dev@example.com  shop  ben                                                oauth     repo             active  -          <when>",
      "Google (google-workspace)  dev@example.com  shop  work@example.com, alex@example.com, x@example.com  composio  Gmail, Calendar  active  -          <when>",
    ]);

    // Disconnecting one made through Composio leaves no grant to revoke, and its event says how it was made.
    events = [];
    await disconnect("google-workspace", { user: "dev@example.com", app: "shop" });
    expect(done()!["message"]).toBe(
      [
        "shop can no longer use dev@example.com's connection to Google (google-workspace).",
        'The connection stays for the other apps; shop gets "not connected" until the person allows it again.',
      ].join("\n"),
    );
    events = [];
    await disconnect("google-workspace", { user: "dev@example.com" });
    expect(done()).toMatchObject({
      message: [
        "Removed dev@example.com's connection to Google (google-workspace).",
        'Every app that used the connection gets "not connected" until the person connects again.',
        "A connection made through Composio holds no token: nothing is left to revoke, and nothing changed at Composio.",
      ].join("\n"),
      data: { id: "google-workspace", revoked: false, removed: [expect.objectContaining({ via: "composio" })] },
    });
    expect(done()!["data"]).not.toHaveProperty("revokeAt");
    const [queued = []] = await db().run([{ sql: "SELECT data FROM events WHERE type = 'provider.disconnected'" }]);
    expect(queued.map((row) => JSON.parse(String(row["data"])))).toEqual([
      expect.objectContaining({ provider: { id: "google-workspace", name: "Google" }, revoked: false, via: "composio" }),
    ]);
    // A person reads no Revoke line for it; one made with the Gateway's client still has it.
    await seedComposioConnection("google-workspace", userId, [{ service: "gmail", id: "ca_1", account: "alex@example.com" }], ["shop"]);
    expect(
      await human((sink) => disconnectProvider({ flags: { user: "dev@example.com" }, out: sink, createCf }, "google-workspace")),
    ).toBe("✓ Removed dev@example.com's connection to Google (google-workspace)\n\nMore: --verbose\n");
    expect(
      await human((sink) => disconnectProvider({ flags: { user: "dev@example.com" }, out: sink, createCf }, "github-oauth")),
    ).toMatch(/^✓ Removed dev@example\.com's connection to GitHub \(github-oauth\)\n\nRevoke  https:\/\/github\.com/);
  });

  it("lists and shows an OAuth provider with no client as served through Composio once the organization has it on", async () => {
    await registerApp("shop", { capabilities: { "google-workspace": { scopes: ["gmail.readonly"], why: "Reads mail." } } });
    await addOAuthProvider("google-workspace");
    await addOAuthProvider("spotify");
    const google = async () => {
      events = [];
      await list();
      return (done()!["data"]["providers"] as Array<Record<string, any>>).find((provider) => provider["id"] === "google-workspace")!;
    };
    // Off: the client is what it needs, and shop is waiting on it.
    expect(await google()).toMatchObject({ composio: false, client: { source: "none" }, apps: ["shop"] });
    expect(done()!["data"]["next"]).toEqual(
      expect.arrayContaining([
        {
          command: "pnpm everyapp secret set GOOGLE_WORKSPACE_CLIENT_ID GOOGLE_WORKSPACE_CLIENT_SECRET",
          note: "shop is waiting on it",
        },
      ]),
    );
    expect(await human((sink) => listProviders({ flags: {}, out: sink, createCf }))).toMatch(
      /\ngoogle-workspace +needs GOOGLE_WORKSPACE_CLIENT_ID \(\+1 more\), 0 connected +shop\n/,
    );

    await db().run([
      { sql: "INSERT INTO org_settings (organization_id, composio, updated_at) VALUES (?, 1, 1)", params: [await orgId()] },
    ]);
    expect(await google()).toMatchObject({ composio: true, client: { source: "none" }, apps: ["shop"] });
    // Nothing is left to set for it, and nothing waits on it; Spotify, which Composio doesn't serve, still needs its client.
    const next = (done()!["data"]["next"] ?? []) as Array<{ command: string }>;
    expect(next.filter((step) => step.command.includes("GOOGLE_WORKSPACE"))).toEqual([]);
    const spotify = (done()!["data"]["providers"] as Array<Record<string, any>>).find((provider) => provider["id"] === "spotify")!;
    expect(spotify).toMatchObject({ composio: false });
    const table = await human((sink) => listProviders({ flags: {}, out: sink, createCf }));
    expect(table).toContain(
      [
        "✓ 2 providers in use on example.com, 1 needs a key",
        "",
        "PROVIDER          KEY                                             APPS",
        "google-workspace  through Composio, 0 connected                   shop",
        "spotify           needs SPOTIFY_CLIENT_ID (+1 more), 0 connected  -",
        "",
      ].join("\n"),
    );
    expect(table).not.toContain("secret set");

    events = [];
    await show("google-workspace");
    expect(done()!["data"]).toMatchObject({ composio: true, client: { source: "none" } });
    expect(done()!["data"]["next"]).toBeUndefined();
    const shown = await human((sink) =>
      showProvider({ flags: {}, out: sink, cwd: tempDir("everyapp-provider-x-"), createCf }, "google-workspace"),
    );
    expect(shown).toContain("\nClient        none needed  served through each person's own Composio\n");

    // A client the Gateway holds is how the provider is served, whatever Composio is.
    gatewayWorker().secrets["GOOGLE_WORKSPACE_CLIENT_ID"] = "id";
    gatewayWorker().secrets["GOOGLE_WORKSPACE_CLIENT_SECRET"] = "secret";
    expect(await google()).toMatchObject({ composio: false, client: { source: "env" } });
  });

  it("disconnects a connection with every app's access to it, queueing the event without an app; --app takes one app's access away and keeps the connection", async () => {
    await addOAuthProvider("github-oauth");
    await registerApp("shop", {});
    await registerApp("notes", {});
    const userId = await devUserId();
    await seedConnection("github-oauth", userId, "ben", ["shop", "notes"]);
    await seedConnection("github-oauth", await adaUserId(), "ada", ["notes"]);
    await addOAuthProvider("google-workspace");
    await seedConnection("google-workspace", userId, "ben-google", ["shop"]);
    const disconnected = async () =>
      ((await db().run([{ sql: "SELECT data FROM events WHERE type = 'provider.disconnected' ORDER BY rowid" }]))[0] ?? []).map(
        (row) => JSON.parse(String(row["data"])),
      );

    await expect(disconnect("github-oauth")).rejects.toMatchObject({
      code: "PROVIDER_CONNECTION_WHICH",
      fix: "one of --user <email> (a person's) or --all (every connection to github-oauth); add --app <app> to take only that app's access away",
    });
    await expect(disconnect("github-oauth", { user: "x@example.com", all: true })).rejects.toMatchObject({
      code: "PROVIDER_CONNECTION_WHICH",
    });
    await expect(disconnect("northwind", { all: true })).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    await expect(disconnect("github-oauth", { user: "nobody@example.com" })).rejects.toMatchObject({
      code: "PROVIDER_CONNECTION_NOT_FOUND",
      rerun: "pnpm everyapp provider connections --provider github-oauth",
    });
    // An app the person never allowed has no access to take.
    await expect(disconnect("github-oauth", { user: "ada@example.com", app: "shop" })).rejects.toMatchObject({
      code: "PROVIDER_CONNECTION_NOT_FOUND",
      message: expect.stringMatching(/^No connection to GitHub for ada@example\.com that shop may use\n/),
    });

    // One app's access: the connection stays, with the other app's access.
    events = [];
    await disconnect("github-oauth", { user: "dev@example.com", app: "shop" });
    expect(done()).toMatchObject({
      message: [
        "shop can no longer use dev@example.com's connection to GitHub (github-oauth).",
        'The Gateway keeps the tokens for the other apps; shop gets "not connected" until the person allows it again.',
      ].join("\n"),
      data: {
        id: "github-oauth",
        name: "GitHub",
        app: "shop",
        revoked: false,
        connections: [expect.objectContaining({ id: "conn_ben", userId, label: "ben", apps: [expect.objectContaining({ id: "notes" })] })],
      },
    });
    expect(done()!["data"]).not.toHaveProperty("removed");
    expect(steps("provider.disconnect").at(-1)).toMatchObject({ status: "ok", data: { id: "github-oauth", app: "shop", removed: 1 } });
    expect((await connectionRows()).map((row) => row["id"])).toEqual(["conn_ada", "conn_ben", "conn_ben-google"]);
    expect(await accessRows()).toEqual(["github-oauth u_ada notes", "github-oauth u_dev notes", "google-workspace u_dev shop"]);
    expect(await disconnected()).toEqual([]);
    await expect(disconnect("github-oauth", { user: "dev@example.com", app: "shop" })).rejects.toMatchObject({
      code: "PROVIDER_CONNECTION_NOT_FOUND",
    });

    // The connection: every app's access to it goes too, and the event names no app.
    events = [];
    await disconnect("github-oauth", { user: "dev@example.com" });
    expect(done()).toMatchObject({
      message: expect.stringContaining(
        [
          "Removed dev@example.com's connection to GitHub (github-oauth).",
          'The Gateway no longer holds the tokens; every app that used the connection gets "not connected" until the person connects again.',
        ].join("\n"),
      ),
      data: {
        id: "github-oauth",
        revoked: false,
        revokeAt: expect.stringMatching(/^https:\/\/github\.com/),
        removed: [expect.objectContaining({ userId, label: "ben", apps: [expect.objectContaining({ id: "notes" })] })],
      },
    });
    expect((await connectionRows()).map((row) => row["id"])).toEqual(["conn_ada", "conn_ben-google"]);
    expect(await accessRows()).toEqual(["github-oauth u_ada notes", "google-workspace u_dev shop"]);
    expect(await disconnected()).toEqual([
      {
        provider: { id: "github-oauth", name: "GitHub" },
        account: { user: { id: userId, email: "dev@example.com", name: "Dev" }, label: "ben" },
        revoked: false,
        via: "oauth",
      },
    ]);

    // --all with --app: that app's access to every connection to the provider.
    events = [];
    await disconnect("github-oauth", { all: true, app: "notes" });
    expect(done()!["data"]).toMatchObject({ app: "notes", connections: [expect.objectContaining({ label: "ada", apps: [] })] });
    expect((await connectionRows()).map((row) => row["id"])).toEqual(["conn_ada", "conn_ben-google"]);
    expect(await accessRows()).toEqual(["google-workspace u_dev shop"]);

    events = [];
    await disconnect("github-oauth", { all: true });
    expect(done()!["data"]["removed"]).toEqual([expect.objectContaining({ label: "ada" })]);
    await expect(disconnect("github-oauth", { all: true })).rejects.toMatchObject({ code: "PROVIDER_CONNECTION_NOT_FOUND" });
    events = [];
    await disconnect("google-workspace", { all: true });
    expect(await connectionRows()).toEqual([]);
    expect(await accessRows()).toEqual([]);
    expect((await disconnected()).length).toBe(3);
  });

  it("removes an OAuth row with its connections, the access apps had to them and its uploaded client, and counts them", async () => {
    await registerApp("shop", {});
    await addOAuthProvider("github-oauth");
    await seedConnection("github-oauth", await devUserId(), "ben", ["shop"]);
    await uploadClient();
    events = [];
    await remove("github-oauth");
    expect(await rows()).toEqual([]);
    expect(await connectionRows()).toEqual([]);
    expect(await accessRows()).toEqual([]);
    expect((await db().run([{ sql: "SELECT provider_id FROM oauth_clients" }]))[0]).toEqual([]);
    expect(done()).toMatchObject({
      message: expect.stringContaining("1 connection to it was deleted"),
      data: { id: "github-oauth", removed: true, connections: 1, client: true },
    });
    expect(done()!["message"]).toContain("The client uploaded under Settings → Integrations → Providers was deleted with it.");
    expect(done()!["message"]).toContain("1 connection to it was deleted (the grants stay at the provider until revoked there).");

    // A connection made through Composio held no token: it leaves no grant behind.
    await addOAuthProvider("slack");
    await seedComposioConnection("slack", await devUserId(), [{ service: "slack", id: "ca_9", account: "acme" }], ["shop"]);
    events = [];
    await remove("slack");
    expect(done()!["message"]).toMatch(/\n1 connection to it was deleted\.$/);
    expect(done()!["message"]).not.toContain("grants");
  });
});


describe("provider add, one step: the key or client asked for in the same run", () => {
  /** Answers each prompt from `answers` by setting name (missing: Enter on nothing), and records the questions. */
  function asker(answers: Record<string, string>) {
    const asked: string[] = [];
    return {
      asked,
      ask: async (name: string, question: string) => {
        asked.push(question);
        return answers[name] ?? "";
      },
    };
  }
  const run = (
    spec: string,
    options: {
      interactive?: boolean;
      ask?: (name: string, question: string) => Promise<string>;
      /** Answers a yes/no question (tests record it). */
      confirm?: (question: string, context?: readonly string[]) => Promise<boolean>;
      env?: Record<string, string>;
      fromEnv?: boolean;
      clientId?: string;
      verbose?: boolean;
      stdin?: string;
    } = {},
  ) => (sink: EventSink) =>
    addAny(
      {
        flags: {
          ...(options.fromEnv ? { "from-env": true } : {}),
          ...(options.clientId ? { "client-id": options.clientId } : {}),
          ...(options.verbose ? { verbose: true } : {}),
        },
        out: sink,
        createCf,
        cwd: tempDir("everyapp-provider-one-step-"),
        readStdin: async () => options.stdin ?? null,
        env: options.env ?? {},
        interactive: options.interactive ?? false,
        ...(options.ask ? { ask: options.ask } : {}),
        ...(options.confirm ? { confirm: options.confirm } : {}),
      },
      spec,
    );
  /** Answers each yes/no question with `yes`, and records what was asked with the lines above it. */
  function confirmer(yes: boolean) {
    const asked: Array<{ question: string; context: readonly string[] }> = [];
    return {
      asked,
      confirm: async (question: string, context: readonly string[] = []) => {
        asked.push({ question, context });
        return yes;
      },
    };
  }
  const installOrgId = async () => String(((await db().run([{ sql: "SELECT id FROM organizations LIMIT 1" }]))[0] ?? [])[0]!["id"]);
  const turnComposioOnInD1 = async () =>
    db().run([
      { sql: "INSERT INTO org_settings (organization_id, composio, updated_at) VALUES (?, 1, 1)", params: [await installOrgId()] },
    ]);
  /** A Gateway user with their Composio linked in the install's organization, as the Gateway stores both. */
  const linkedUser = async (id: string, email: string, verified = true) =>
    db().run([
      { sql: "INSERT INTO users (id, name, email, email_verified) VALUES (?, ?, ?, ?)", params: [id, id, email, verified ? 1 : 0] },
      {
        sql: `INSERT INTO composio_links (organization_id, user_id, key_enc, account_label, composio_org_id, composio_project_id, composio_user_id, created_at, updated_at)
VALUES (?, ?, 'sealed', ?, 'org', 'project', 'user', 1, 1)`,
        params: [await installOrgId(), id, email],
      },
    ]);

  /**
   * The Google page's steps, as a terminal 80 columns wide shows them: the
   * page's own words, each link's URL under its step, the redirect URI
   * under the step that names it, and a blank line between steps.
   */
  const GOOGLE_STEPS = [
    "1. Signed in to Google, create a Cloud project (for example EveryApp). With",
    "   Google Workspace, put it in your organization.",
    "   https://console.cloud.google.com/projectcreate",
    "",
    "2. Enable the APIs your apps use: for OpenSEO, the Search Console API, the",
    "   Analytics Admin API and the Analytics Data API; for OpenCRM, the Gmail API",
    "   and the Google Calendar API.",
    "   Search Console API   https://console.cloud.google.com/apis/library/searchconsole.googleapis.com",
    "   Analytics Admin API  https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com",
    "   Analytics Data API   https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com",
    "",
    "3. Set up the consent screen: an app name people will see, a support email, and",
    "   the audience: Internal (your Workspace only, no review) or External.",
    "   https://console.cloud.google.com/auth/overview",
    "",
    "4. On Data Access, add only the scopes your apps use: webmasters.readonly and",
    "   analytics.readonly for OpenSEO, gmail.readonly and calendar.readonly for",
    "   OpenCRM.",
    "   https://console.cloud.google.com/auth/scopes",
    "",
    "5. Create a client: type Web application, and under Authorized redirect URIs add",
    "   the redirect URI. Copy the Client ID and Client secret, or select Download",
    "   JSON.",
    "   Create a client  https://console.cloud.google.com/auth/clients",
    "   Redirect URI     https://example.com/connect/google-workspace/callback",
    "",
    "6. External only: while the app is in Testing, add each person under Audience →",
    "   Test users. Their access expires every 7 days until you publish the app.",
    "   Personal Gmail accounts",
    "   https://everyapp.com/docs/google-personal-accounts",
    "",
  ];

  it("at a terminal, provider add google-workspace says what to do at Google, asks for the client and sets it", async () => {
    const { asked, ask } = asker({
      GOOGLE_WORKSPACE_CLIENT_ID: "1234.apps.googleusercontent.com",
      GOOGLE_WORKSPACE_CLIENT_SECRET: "GOCSPX-shh",
    });
    const shown = await human(run("google-workspace", { interactive: true, ask }));
    // Where a preset's client goes isn't said: its hosts are EveryApp's own.
    expect(shown).toBe(
      [
        "✓ Registered Google (google-workspace) on example.com",
        "",
        ...GOOGLE_STEPS,
        "7. Paste the Client ID and Client Secret.",
        "",
        "Docs  https://everyapp.com/docs/providers/google",
        "✓ Set GOOGLE_WORKSPACE_CLIENT_ID and GOOGLE_WORKSPACE_CLIENT_SECRET on the Gateway",
        "Apps can now list google-workspace. Live now, no deploy needed.",
        "",
      ].join("\n"),
    );
    expect(asked).toEqual(["Client id", "Client secret"]);
    expect(gatewayWorker().secrets).toMatchObject({
      GOOGLE_WORKSPACE_CLIENT_ID: "1234.apps.googleusercontent.com",
      GOOGLE_WORKSPACE_CLIENT_SECRET: "GOCSPX-shh",
    });
    expect(shown).not.toContain("GOCSPX-shh");

    // Run again: the client is set, so nothing is asked.
    const again = asker({});
    const second = await human(run("google-workspace", { interactive: true, ask: again.ask }));
    expect(again.asked).toEqual([]);
    expect(second).toBe(
      [
        "✓ Google (google-workspace) is on example.com",
        "Its client is set. Apps can list google-workspace; each person connects once, from inside an app.",
        "",
      ].join("\n"),
    );
  });

  it("while Composio is on, tells a person who linked theirs that the provider is ready through it, and asks whether to add an OAuth app all the same", async () => {
    await registerApp("shop", {});
    await turnComposioOnInD1();
    // The Cloudflare login's email is a verified Gateway user's, and that user linked.
    await linkedUser("u_dev", "Dev@example.com");
    // No: it ends there.
    const no = confirmer(false);
    const none = asker({});
    const shown = await human(run("slack", { interactive: true, ask: none.ask, confirm: no.confirm }));
    expect(no.asked).toEqual([{ question: "Add your own OAuth app instead?", context: ["Slack is ready through Composio."] }]);
    expect(none.asked).toEqual([]);
    expect(shown).toBe(
      [
        "✓ Registered Slack (slack) on example.com",
        "✓ Slack is ready through Composio",
        "",
      ].join("\n"),
    );
    expect(gatewayWorker().secrets["SLACK_CLIENT_ID"]).toBeUndefined();

    // What a script reads of such a run.
    events = [];
    await run("slack", { interactive: true, confirm: confirmer(false).confirm })(out());
    expect(steps("provider.redirect")).toEqual([]);
    expect(done()).toMatchObject({
      message: "Slack (slack) is on example.com.\nSlack is ready through Composio: it needs no OAuth app.",
      data: { id: "slack", kind: "oauth", client: { source: "none" }, composio: true },
    });

    // Yes: the client is asked for and set, and the provider is served with it from then on.
    const yes = confirmer(true);
    const { asked, ask } = asker({ SLACK_CLIENT_ID: "123.456", SLACK_CLIENT_SECRET: "slack-shh" });
    const again = await human(run("slack", { interactive: true, ask, confirm: yes.confirm }));
    expect(yes.asked.map((each) => each.question)).toEqual(["Add your own OAuth app instead?"]);
    expect(asked).toEqual(["Client id", "Client secret"]);
    expect(again).toMatch(/^✓ Slack \(slack\) is on example\.com\n\n1\. /);
    expect(again).toContain("\n✓ Set SLACK_CLIENT_ID and SLACK_CLIENT_SECRET on the Gateway\nApps can now list slack. Live now, no deploy needed.\n");
    expect(gatewayWorker().secrets).toMatchObject({ SLACK_CLIENT_ID: "123.456", SLACK_CLIENT_SECRET: "slack-shh" });

    // A client is held now: Composio isn't offered for the provider any more.
    const never = confirmer(true);
    await human(run("slack", { interactive: true, ask: asker({}).ask, confirm: never.confirm }));
    expect(never.asked).toEqual([]);
  });

  it("asks nobody about Composio who hasn't linked theirs, isn't a person at a terminal with no client in hand, or adds a provider it doesn't serve", async () => {
    await registerApp("shop", {});
    const never = confirmer(true);

    // While Composio is off nobody is asked: the client is asked for, as before.
    const off = asker({});
    await human(run("hubspot-oauth", { interactive: true, ask: off.ask, confirm: never.confirm }));
    expect(off.asked).toEqual(["Client id"]);

    // While it is on, the same for a person who hasn't linked theirs: someone else's link is not theirs,
    // and an unverified user with the login's email is not them.
    await turnComposioOnInD1();
    await linkedUser("u_ada", "ada@example.com");
    await linkedUser("u_claimed", "dev@example.com", false);
    const unlinked = asker({});
    await human(run("zoom", { interactive: true, ask: unlinked.ask, confirm: never.confirm }));
    expect(unlinked.asked).toEqual(["Client id"]);
    await db().run([{ sql: "DELETE FROM org_settings" }, { sql: "DELETE FROM composio_links" }, { sql: "DELETE FROM users" }]);
    const next = { command: "pnpm everyapp secret set GOOGLE_WORKSPACE_CLIENT_ID GOOGLE_WORKSPACE_CLIENT_SECRET" };

    // Nobody at a terminal (--json, CI, piped): the steps and the command next, as before.
    events = [];
    await run("google-workspace", { confirm: never.confirm })(out());
    expect(steps("provider.redirect")).toHaveLength(1);
    expect(done()).toMatchObject({ data: { id: "google-workspace", composio: false, client: { source: "none" }, next: [next] } });
    expect(await human(run("google-workspace", { confirm: never.confirm }))).toContain(
      "\n7. Set the Client ID and Client Secret with the command below.\n",
    );

    // The same with Composio on and their own linked: nothing is asked, and the data says the provider is served through it.
    await turnComposioOnInD1();
    await linkedUser("u_dev", "dev@example.com");
    events = [];
    await run("google-workspace", { confirm: never.confirm })(out());
    expect(done()).toMatchObject({ data: { id: "google-workspace", composio: true, client: { source: "none" }, next: [next] } });

    // A person who gave the client, by flag and pipe or from the environment, is setting it.
    await human(
      run("github-oauth", {
        interactive: true,
        clientId: "Iv1.abc",
        stdin: "GITHUB_OAUTH_CLIENT_SECRET=gh-shh\n",
        confirm: never.confirm,
      }),
    );
    expect(gatewayWorker().secrets).toMatchObject({ GITHUB_OAUTH_CLIENT_ID: "Iv1.abc", GITHUB_OAUTH_CLIENT_SECRET: "gh-shh" });
    await human(
      run("notion-oauth", {
        interactive: true,
        fromEnv: true,
        env: { NOTION_OAUTH_CLIENT_ID: "notion-id", NOTION_OAUTH_CLIENT_SECRET: "notion-shh" },
        confirm: never.confirm,
      }),
    );
    expect(gatewayWorker().secrets).toMatchObject({ NOTION_OAUTH_CLIENT_ID: "notion-id" });
    // --from-env says where the client comes from, even with nothing exported.
    await human(run("linear-oauth", { interactive: true, fromEnv: true, ask: asker({}).ask, confirm: never.confirm }));

    // Composio doesn't serve Spotify: its client is asked for.
    const { asked, ask } = asker({});
    await human(run("spotify", { interactive: true, ask, confirm: never.confirm }));
    expect(asked).toEqual(["Client id"]);

    expect(never.asked).toEqual([]);
  });

  it("a preset whose page has no steps of its own gets one: its console and the redirect URI under it", async () => {
    const { ask } = asker({ DROPBOX_OAUTH_CLIENT_ID: "dbx-id", DROPBOX_OAUTH_CLIENT_SECRET: "dbx-shh" });
    expect(await human(run("dropbox", { interactive: true, ask }))).toContain(
      [
        "✓ Registered Dropbox (dropbox) on example.com",
        "",
        "1. Create an OAuth app in Dropbox's console, with this redirect URI.",
        "   Console       https://www.dropbox.com/developers/apps",
        "   Redirect URI  https://example.com/connect/dropbox/callback",
        "",
        "2. Paste the Client ID and Client Secret.",
        "",
        "Docs  https://everyapp.com/docs/providers/dropbox",
        "",
      ].join("\n"),
    );
    // For a script, the same step with its links in the sentence.
    events = [];
    await run("spotify")(out());
    expect(done()!["message"]).toContain(
      [
        "1. Create an OAuth app in Spotify's console (https://developer.spotify.com/dashboard), with this redirect URI",
        "   https://example.com/connect/spotify/callback",
        "2. Set the Client ID and Client Secret with the command below.",
      ].join("\n"),
    );
  });

  it("asks which Gateway once when the account has two, though the key's step opens the Gateway again", async () => {
    // A second, named Gateway beside the default (multi-gateway, #867).
    const install = (await readInstall(db()))!;
    const demo = account.createDatabase("every-app-gateway-demo");
    await writeInstall(cfD1Database(account.cf, demo.uuid), { ...install, gatewayHost: "demo.example.com" });
    terminal.on = true;
    const { asked, ask } = asker({ GRANOLA_API_KEY: "grn-shh" });

    await human(run("granola", { interactive: true, ask }));

    expect(terminal.picks).toBe(1);
    expect(asked).toEqual(["GRANOLA_API_KEY"]);
    expect(gatewayWorker().secrets["GRANOLA_API_KEY"]).toBe("grn-shh");
  });

  it("Enter on nothing sets nothing and names the one command next, exiting cleanly", async () => {
    // The id typed, the secret not: never half a client.
    const { ask } = asker({ GOOGLE_WORKSPACE_CLIENT_ID: "1234.apps.googleusercontent.com" });
    const shown = await human(run("google-workspace", { interactive: true, ask }));
    expect(gatewayWorker().secrets["GOOGLE_WORKSPACE_CLIENT_ID"]).toBeUndefined();
    expect(shown).toContain("\nNext:\n  pnpm everyapp secret set GOOGLE_WORKSPACE_CLIENT_ID GOOGLE_WORKSPACE_CLIENT_SECRET\n");
    expect(shown).not.toContain("Apps can now");
  });

  it("unattended, says the steps and the command next; the manifest entry and scope rules only with --verbose", async () => {
    expect(await human(run("google-workspace"))).toBe(
      [
        "✓ Registered Google (google-workspace) on example.com",
        "",
        ...GOOGLE_STEPS,
        "7. Set the Client ID and Client Secret with the command below.",
        "",
        "Docs  https://everyapp.com/docs/providers/google",
        "",
        "Next:",
        "  pnpm everyapp secret set GOOGLE_WORKSPACE_CLIENT_ID GOOGLE_WORKSPACE_CLIENT_SECRET",
        "",
      ].join("\n"),
    );
    const verbose = await human(run("google-workspace", { verbose: true }));
    expect(verbose).toContain('In an app\'s capabilities: { "google-workspace": { scopes: [<Google\'s own scopes>], why: "..." } }');
    expect(verbose).toContain("Scopes: space-separated, short ones joined onto https://www.googleapis.com/auth/; the Gateway adds openid, email;");
    expect(verbose).not.toContain("Scope sets");
    expect(gatewayWorker().secrets["GOOGLE_WORKSPACE_CLIENT_ID"]).toBeUndefined();
  });

  it("provider add <id> of an API-key provider: where the key comes from, the key asked for and set", async () => {
    const { asked, ask } = asker({ OPENROUTER_API_KEY: "sk-or-shh" });
    expect(await human(run("openrouter", { interactive: true, ask }))).toBe(
      [
        "✓ OpenRouter (openrouter) is on example.com",
        "",
        // The OpenRouter page's own steps, each link's URL under its step.
        "1. Sign in or sign up at openrouter.ai, with Google, GitHub or an email address.",
        "   https://openrouter.ai/sign-in",
        "",
        "2. Add credits at Settings → Credits: $10 is a good start, $5 the minimum.",
        "   Without credits every call fails.",
        "   https://openrouter.ai/settings/credits",
        "",
        "3. Open Settings → Keys and select Create Key. Give it a monthly credit limit",
        "   you're happy to lose.",
        "   https://openrouter.ai/settings/keys",
        "",
        "4. Copy the key. It's shown once.",
        "",
        "5. Paste it below.",
        "",
        "Docs  https://everyapp.com/docs/providers/openrouter",
        "✓ Set OPENROUTER_API_KEY on the Gateway",
        "Apps can now list openrouter under providers. Live now, no deploy needed.",
        "",
      ].join("\n"),
    );
    expect(asked).toEqual(["OPENROUTER_API_KEY"]);
    expect(gatewayWorker().secrets["OPENROUTER_API_KEY"]).toBe("sk-or-shh");

    // A provider whose page has no steps of its own: where its key is made.
    const exa = asker({ EXA_API_KEY: "exa-shh" });
    expect(await human(run("exa", { interactive: true, ask: exa.ask }))).toContain(
      [
        "✓ Exa (exa) is on example.com",
        "",
        `1. Create a key at ${CAPABILITIES["exa"].docs}`,
        "2. Paste it below.",
        "",
        "Docs  https://everyapp.com/docs/providers/exa",
        "",
      ].join("\n"),
    );

    // Unattended: the key isn't asked for; --json data names the command next.
    events = [];
    await run("dataforseo")(out());
    expect(done()).toMatchObject({
      message: [
        "DataForSEO (dataforseo) is on example.com.",
        "1. Sign up at app.dataforseo.com (https://app.dataforseo.com/register) and confirm your email. New accounts get $1 of credit.",
        "2. Open API Access (https://app.dataforseo.com/api-access) for your API login and API password (not your dashboard password; after 24 hours, Send by e-mail resends it).",
        "3. Leave the IP Access list empty.",
        "4. Optional, before real use: Add Funds ($50 minimum) and set a daily limit under API Settings (https://app.dataforseo.com/api-settings).",
        "5. The key is login:password: the API login, a colon, then the API password.",
        "6. Set it with the command below.",
        "Docs: https://everyapp.com/docs/providers/dataforseo",
      ].join("\n"),
      data: {
        id: "dataforseo",
        name: "DataForSEO",
        kind: "api_key",
        source: "catalog",
        hosts: expect.any(Array),
        settings: ["DATAFORSEO_API_KEY"],
        docs: "https://everyapp.com/docs/providers/dataforseo",
        keySet: false,
        next: [{ command: "pnpm everyapp secret set DATAFORSEO_API_KEY" }],
      },
    });
    expect(steps("provider.setup")[0]).toMatchObject({ data: { id: "dataforseo", docs: "https://everyapp.com/docs/providers/dataforseo" } });
  });

  /** `provider update <id>` with the seams `run` gives `provider add`. */
  const runUpdate = (
    id: string,
    options: {
      interactive?: boolean;
      ask?: (name: string, question: string) => Promise<string>;
      env?: Record<string, string>;
      stdin?: string;
    } = {},
  ) => (sink: EventSink) =>
    updateProvider(
      {
        flags: options.env ? { "from-env": true } : {},
        out: sink,
        createCf,
        readStdin: async () => options.stdin ?? null,
        env: options.env ?? {},
        interactive: options.interactive ?? false,
        ...(options.ask ? { ask: options.ask } : {}),
      },
      id,
    );

  it("provider update <id> replaces a set key by the provider's id: asked for, from the environment or piped", async () => {
    gatewayWorker().secrets["GITHUB_API_TOKEN"] = "wrong";
    await registerApp("shop", { capabilities: { github: { access: "read" } } });
    const { asked, ask } = asker({ GITHUB_API_TOKEN: "ghp-right" });
    expect(await human(runUpdate("github", { interactive: true, ask }))).toBe(
      [
        "✓ Set GITHUB_API_TOKEN on the Gateway",
        "✓ Set GitHub's key on example.com",
        "",
        "Live now, no deploy needed.",
        "Used by shop.",
        "",
      ].join("\n"),
    );
    expect(asked).toEqual(["GITHUB_API_TOKEN (Enter keeps it)"]);
    expect(gatewayWorker().secrets["GITHUB_API_TOKEN"]).toBe("ghp-right");

    // Scripts: --from-env, or piped NAME=value lines.
    events = [];
    await runUpdate("github", { env: { GITHUB_API_TOKEN: "ghp-env" } })(out());
    expect(done()).toMatchObject({
      message: "Set GitHub's key on example.com",
      data: { id: "github", settings: ["GITHUB_API_TOKEN"], set: ["GITHUB_API_TOKEN"], apps: ["shop"] },
    });
    expect(gatewayWorker().secrets["GITHUB_API_TOKEN"]).toBe("ghp-env");
    await runUpdate("github", { stdin: "GITHUB_API_TOKEN=ghp-piped\n" })(out());
    expect(gatewayWorker().secrets["GITHUB_API_TOKEN"]).toBe("ghp-piped");

    // Nobody to ask and nothing given: nothing changes, and the command to run next is named.
    events = [];
    await runUpdate("github")(out());
    expect(done()).toMatchObject({
      message: "GitHub's key on example.com is as it was",
      data: { set: [], next: [{ command: "pnpm everyapp provider update github --from-env" }] },
    });
    // Enter on nothing: the same, with nothing to run.
    expect(await human(runUpdate("github", { interactive: true, ask: asker({}).ask }))).toBe(
      "GitHub's key on example.com is as it was\n",
    );
    expect(gatewayWorker().secrets["GITHUB_API_TOKEN"]).toBe("ghp-piped");

    await expect(runUpdate("nope")(out())).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
    await expect(runUpdate("email")(out())).rejects.toMatchObject({ code: "PROVIDER_NOT_FOUND" });
  });

  it("provider update asks for each of several settings, and Enter keeps the one that is set", async () => {
    gatewayWorker().secrets["CLOUDFLARE_ACCOUNT_ID"] = "0123456789abcdef0123456789abcdef";
    gatewayWorker().secrets["WORKERS_AI_API_TOKEN"] = "wrong";
    const { asked, ask } = asker({ WORKERS_AI_API_TOKEN: "right" });
    events = [];
    await runUpdate("workers-ai", { interactive: true, ask })(out());
    expect(asked.sort()).toEqual(["CLOUDFLARE_ACCOUNT_ID (Enter keeps it)", "WORKERS_AI_API_TOKEN (Enter keeps it)"]);
    expect(done()!["data"]).toMatchObject({ set: ["WORKERS_AI_API_TOKEN"], apps: [] });
    expect(gatewayWorker().secrets["WORKERS_AI_API_TOKEN"]).toBe("right");
    expect(gatewayWorker().secrets["CLOUDFLARE_ACCOUNT_ID"]).toBe("0123456789abcdef0123456789abcdef");
  });

  it("provider add of a provider whose key is set offers to replace it at a terminal, and names provider update otherwise", async () => {
    gatewayWorker().secrets["GITHUB_API_TOKEN"] = "wrong";
    const { ask } = asker({ GITHUB_API_TOKEN: "ghp-right" });
    const questions: string[] = [];
    const add = (confirmed: boolean | null) => (sink: EventSink) =>
      addAny(
        {
          flags: {},
          out: sink,
          createCf,
          cwd: tempDir("everyapp-provider-replace-"),
          readStdin: async () => null,
          env: {},
          interactive: confirmed !== null,
          ask,
          confirm: async (question) => {
            questions.push(question);
            return confirmed === true;
          },
        },
        "github",
      );
    // Unattended: nothing asked, the command on a line of its own.
    expect(await human(add(null))).toBe(
      [
        "✓ GitHub (github) is on example.com",
        "",
        "Docs  https://everyapp.com/docs/providers/github",
        "Its key is set. Apps can list github.",
        "Replace it:  pnpm everyapp provider update github",
        "",
      ].join("\n"),
    );
    expect(questions).toEqual([]);
    // No: the same, nothing set.
    expect(await human(add(false))).toContain("Its key is set. Apps can list github.\nReplace it:  pnpm everyapp provider update github\n");
    expect(gatewayWorker().secrets["GITHUB_API_TOKEN"]).toBe("wrong");
    // Yes: the new key asked for and set.
    events = [];
    await add(true)(out());
    expect(questions).toEqual(["Replace its key?", "Replace its key?"]);
    expect(done()!["data"]).toMatchObject({ keySet: true, replaced: ["GITHUB_API_TOKEN"] });
    expect(gatewayWorker().secrets["GITHUB_API_TOKEN"]).toBe("ghp-right");
    expect(await human(add(true))).toContain("\nReplaced GitHub's key. Live now, no deploy needed.\n");
  });

  it("--from-env sets every setting from the variables of their names; part of them is refused, nothing set", async () => {
    events = [];
    await run("dataforseo", { fromEnv: true, env: { DATAFORSEO_API_KEY: "login:pass" } })(out());
    expect(gatewayWorker().secrets["DATAFORSEO_API_KEY"]).toBe("login:pass");
    expect(done()).toMatchObject({ data: { keySet: true } });
    expect(done()!["data"]["next"]).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain("login:pass");

    // A setting the Gateway has already (CLOUDFLARE_ACCOUNT_ID) isn't needed again.
    expect(gatewayWorker().secrets["CLOUDFLARE_ACCOUNT_ID"]).toBeDefined();
    await run("workers-ai", { fromEnv: true, env: { WORKERS_AI_API_TOKEN: "cf-token" } })(out());
    expect(gatewayWorker().secrets["WORKERS_AI_API_TOKEN"]).toBe("cf-token");

    await expect(run("ai-gateway", { fromEnv: true, env: { AI_GATEWAY_API_KEY: "gw-token" } })(out())).rejects.toMatchObject({
      code: "PROVIDER_CLIENT_INCOMPLETE",
      message: expect.stringMatching(/^Cloudflare AI Gateway's key needs AI_GATEWAY_ID too\nNothing was set; the provider is built in\.$/),
    });
    expect(gatewayWorker().secrets["AI_GATEWAY_API_KEY"]).toBeUndefined();
  });

  it("routes an OAuth preset's id and a spec file, and refuses an unknown id and a service", async () => {
    await run("github-oauth")(out());
    expect((await rows()).map((row) => row["id"])).toEqual(["github-oauth"]);
    expect(done()).toMatchObject({ data: { id: "github-oauth", kind: "oauth" } });

    await expect(run("nothing-here")(out())).rejects.toMatchObject({
      code: "PROVIDER_NOT_FOUND",
      message: "nothing-here isn't a provider's id",
      fix: "use an id from pnpm everyapp provider list --all or pnpm everyapp provider presets",
      data: undefined,
    });
    // A part of an id, or a typo of one, names the id it is closest to, and that is the whole fix.
    await expect(run("google")(out())).rejects.toMatchObject({
      code: "PROVIDER_NOT_FOUND",
      data: { didYouMean: "google-workspace" },
      fix: undefined,
    });
    await expect(run("opnrouter")(out())).rejects.toMatchObject({ data: { didYouMean: "openrouter" } });
    expect(await human((sink) => run("google")(sink).catch((error) => reportFailure(sink, error)))).toBe(
      [
        "✗ google isn't a provider's id",
        "  Did you mean google-workspace?",
        "",
      ].join("\n"),
    );
    expect(await human((sink) => run("nothing-here")(sink).catch((error) => reportFailure(sink, error)))).toBe(
      [
        "✗ nothing-here isn't a provider's id",
        "  Fix: use an id from pnpm everyapp provider list --all or pnpm everyapp provider presets",
        "",
      ].join("\n"),
    );
    await expect(run("email")(out())).rejects.toMatchObject({ code: "PROVIDER_BUILTIN" });
  });
});
