/**
 * Every App application manifest.
 *
 * The manifest is the single source of truth for an app's identity, resources,
 * and public surface. It is authored as `everyapp.config.ts` in an app repo,
 * turned into the Worker definition by the app's `cloudflare.config.ts`
 * (`everyAppWorker()` from `@every-app/sdk/cloudflare`), and snapshotted as a
 * JSON column on the gateway `apps` registry row.
 *
 * This module defines the manifest shape and validators. It is intentionally
 * dependency-light (zod, and the SDK's list of capabilities) so it can be
 * shared by the perimeter package and the CLI without duplicated schema
 * definitions.
 */
import {
  catalogBindingFor,
  catalogOf,
  pipelineNamesFor,
  r2BindingsOf,
} from "@every-app/sdk/cloudflare/sentinel";
import { z } from "zod";
import {
  CATALOG,
  MAX_OAUTH_SCOPES,
  canonicalScope,
  capabilityIdsOf,
  capabilitySettings,
  EMAIL_SET_COMMAND,
  gatewaySettingOwner,
  isCapabilityId,
  isReservedAppSecretName,
  isSignInSettingName,
  isSettableGatewaySetting,
  RESERVED_APP_SECRET_NAMES_TEXT,
  providerIds,
  secretEntries,
  secretNames,
  settingNames,
  settingValueProblem,
  type CapabilityLookup,
  type SettingNeedFields,
  APP_SINK_PATTERNS_MAX,
  TOOL_NAME_PATTERN,
  TOOL_RISKS,
  appSinkPatternProblem,
} from "@every-app/sdk/internal";
import {
  isMcpPath,
  matchPublicRoute,
  PUBLIC_ASSET_METHODS,
} from "../publicRoutes";
import { GATEWAY_ROOT, gatewayNames, RESOURCE_SEPARATOR } from "./gatewayNames";

/** A single declared public route. Methods default to GET-only when omitted. */
export const PublicRouteSchema = z.object({
  /**
   * Glob path, always absolute. `*` matches a single path segment; `**`
   * matches one-or-more segments. A bare catch-all (`/*`, `/**`, `*`) is a
   * hard error — see {@link validateManifest}.
   */
  path: z.string(),
  /** HTTP methods this public route answers. Defaults to `["GET"]`. */
  methods: z.array(z.string()).optional(),
  /**
   * A bearer route: a native app ("Sign in with Every App") or a script
   * with a personal token reaches it with its Gateway token only, on every
   * method (so it takes no `methods`). Cloudflare Access lets it through
   * like any public route; the Gateway refuses a session cookie there (401)
   * and never serves it anonymously.
   */
  bearer: z.literal(true).optional(),
});
export type PublicRoute = z.infer<typeof PublicRouteSchema>;

/**
 * The most `publicAssets` patterns a manifest may list: each one is an
 * override on the app's Cloudflare Access destination, which holds 25.
 */
export const MAX_PUBLIC_ASSETS = 25;

// One schema: the strict one an author's everyapp.config.ts and every
// registration are checked against. A stored row is read with
// {@link ManifestSchema}, derived from it ({@link loosen}).
/**
 * A Durable Object or Workflow class: its binding name, the class, and the
 * helper Worker that defines it (`workers`), when not the app's own.
 */
const ClassResourceSchema = z.object({
  name: z.string(),
  className: z.string(),
  worker: z.string().optional(),
});

/**
 * A Hyperdrive config the app's Workers bind: every one of them, or only
 * the helper Worker `worker` names. Each is named after the app's Worker
 * in the account, `<worker>--<binding>`.
 */
const HyperdriveResourceSchema = z.object({
  name: z.string(),
  worker: z.string().optional(),
  /**
   * Whether Hyperdrive caches the config's read queries: "off" (the
   * default), since Hyperdrive never invalidates a cached read when the
   * app writes, and app code reads its own writes; "default" turns on
   * Cloudflare's own caching (60 s, stale for 15 s more).
   */
  caching: z.enum(["off", "default"]).optional(),
  /**
   * The soft limit on connections Hyperdrive opens to the database. 5 is
   * Cloudflare's minimum; its maximum depends on the account's plan, so
   * Cloudflare checks that. Left out, an existing config keeps its limit.
   */
  originConnectionLimit: z.number().int().min(5).optional(),
});

/**
 * How a queue's consumer takes its messages: Cloudflare's consumer
 * settings (`@cloudflare/config`'s `QueueConsumerTriggerOptions`), and
 * the helper Worker (`workers`) that consumes, when not the app's own.
 */
const QueueConsumerSchema = z.object({
  worker: z.string().optional(),
  /** The most messages one batch holds. */
  maxBatchSize: z.number().optional(),
  /** The most seconds to wait to fill a batch. */
  maxBatchTimeout: z.number().optional(),
  /** How many times a message is retried before it goes to `deadLetterQueue` (or is dropped). */
  maxRetries: z.number().optional(),
  /** The most consumer invocations at once; null (or unset) scales with the backlog. */
  maxConcurrency: z.number().nullable().optional(),
  /** The seconds to wait before a message is retried. */
  retryDelay: z.number().optional(),
  /** The milliseconds a pulled message stays hidden (Cloudflare's setting, kept as given). */
  visibilityTimeoutMs: z.number().optional(),
  /** Another of the app's queue bindings, which takes the messages that ran out of retries. */
  deadLetterQueue: z.string().optional(),
});

/**
 * A Cloudflare Queue the app's Workers produce to (every one of them binds
 * it), consumed by the app's own Worker (`consumer: true`) or by the
 * helper Worker `consumer.worker` names. Each is named after the app's
 * Worker in the account, `<worker>--<binding>` ({@link queueNameFor}).
 */
const QueueResourceSchema = z.object({
  name: z.string(),
  consumer: z.union([z.literal(true), QueueConsumerSchema]).optional(),
});

/** The distance metrics a Vectorize index can be created with. */
export const VECTORIZE_METRICS = [
  "cosine",
  "euclidean",
  "dot-product",
] as const;

/**
 * The embedding models Cloudflare creates a Vectorize index for by name,
 * with their dimensions and metric (`cf vectorize create --help`'s choices).
 */
export const VECTORIZE_PRESETS = [
  "@cf/baai/bge-small-en-v1.5",
  "@cf/baai/bge-base-en-v1.5",
  "@cf/baai/bge-large-en-v1.5",
  "openai/text-embedding-ada-002",
  "cohere/embed-multilingual-v2.0",
] as const;

/** Cloudflare's range for a Vectorize index's dimensions. */
export const VECTORIZE_DIMENSIONS = { min: 32, max: 1536 } as const;

/**
 * A Vectorize index every one of the app's Workers binds, named after the
 * app's Worker in the account (`<worker>--<binding>`,
 * {@link vectorizeNameFor}): either `dimensions` and `metric`, or a
 * `preset` (one form only; the strict schema says which is missing).
 */
const VectorizeResourceSchema = z.object({
  name: z.string(),
  dimensions: z.number().optional(),
  metric: z.string().optional(),
  preset: z.string().optional(),
});

/**
 * An AI Gateway of the app's own in the Cloudflare account, which every
 * one of its Workers binds as `{ id, accountId, url }` (a `json` binding).
 * Its id is `<worker>-<binding>` ({@link aiGatewayIdFor}).
 */
const AiGatewayResourceSchema = z.object({
  name: z.string(),
  /** Whether the gateway keeps a log of each request (on by default). */
  collectLogs: z.boolean().optional(),
  /** How long, in seconds, the gateway caches a response; 0 (the default) caches nothing. */
  cacheTtl: z.number().int().min(0).optional(),
});

/**
 * A Cloudflare `send_email` binding every one of the app's Workers gets,
 * beside the Gateway's email capability (which stays the recommended way
 * to send): the senders it may use, and one destination or a list of
 * them. Nothing is made in the account; Cloudflare checks the addresses
 * when the Worker sends.
 */
const SendEmailResourceSchema = z.object({
  name: z.string(),
  allowedSenderAddresses: z.array(z.string()).optional(),
  destinationAddress: z.string().optional(),
  allowedDestinationAddresses: z.array(z.string()).optional(),
});

/**
 * A Cloudflare Secrets Store secret every one of the app's Workers binds:
 * a secret in the account's store named `<worker>--<binding>`
 * ({@link storeSecretNameFor}), created by the deploy from the binding's
 * value in the app's `.everyapp/secrets.env`.
 */
const SecretsStoreResourceSchema = z.object({ name: z.string() });

/** Cloudflare's limit on an Analytics Engine dataset's name. */
const MAX_DATASET_NAME_LENGTH = 128;

/**
 * An Analytics Engine dataset the app's Workers write to, by binding:
 * `dataset` as written, or named after the app's Worker
 * ({@link analyticsDatasetFor}).
 */
const AnalyticsEngineResourceSchema = z.object({
  name: z.string(),
  dataset: z.string().optional(),
});

/**
 * A Cloudflare Artifacts binding (git-compatible repos), by binding: the
 * namespace is named after the app's Worker ({@link artifactsNamespaceFor}).
 */
const ArtifactsResourceSchema = z.object({ name: z.string() });

const CompatibilityDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD");

/**
 * The records keyed by an id (`capabilities`) take `z.string()`
 * keys and check each id in their refinement, so that every problem in the
 * record is reported in one pass. A key schema would read as zod 4's own
 * `Invalid key in record` and, since that issue stops the refinement, one
 * malformed id would hide the reserved-id check and every sibling entry's
 * problem until it was fixed. `when` runs the refinement on any object the
 * record got, so a value's problem doesn't hide a key's either.
 */
const everyKey: z.core.$ZodSuperRefineParams = {
  when: ({ value }) =>
    typeof value === "object" && value !== null && !Array.isArray(value),
};

export const MigrationsSchema = z
  .object({
    /**
     * What writes and applies the migrations: "drizzle" (drizzle-kit),
     * "d1-sql" (SQL files written some other way, e.g. Prisma's generated
     * SQL for D1), or "prisma" (`prisma migrate deploy`, Postgres only).
     */
    engine: z.enum(["drizzle", "d1-sql", "prisma"]),
    /**
     * The database the migrations are for: "sqlite" (the default), the D1
     * database `binding` names; "postgresql", the Postgres database at
     * POSTGRES_DATABASE_URL in the app's secrets file, which the deploy
     * migrates before it uploads (`drizzle-kit migrate`, or
     * `prisma migrate deploy` on the "prisma" engine).
     */
    dialect: z.enum(["sqlite", "postgresql"]).optional(),
    /**
     * Directory of SQL migration files, relative to the app root. On the
     * "prisma" engine the deploy skips the migration when it is set and
     * missing; unset, Prisma finds its migrations through its config.
     */
    dir: z.string().optional(),
    /**
     * The app's drizzle config (or, on the "prisma" engine, its
     * prisma.config.ts), relative to the app root, when it isn't the
     * tool's default: the schema check and the Postgres migration run the
     * tool with it.
     */
    config: z.string().min(1).optional(),
    /** D1 binding to migrate. Defaults to the first declared D1 binding. */
    binding: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.engine === "prisma" && value.dialect !== "postgresql") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["engine"],
        message:
          'Prisma migrations run on Postgres (dialect "postgresql"); D1 takes the generated SQL through "d1-sql"',
      });
    }
    if (value.dialect === "postgresql") {
      if (value.engine === "d1-sql") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["engine"],
          message:
            'Postgres migrations run on the "drizzle" or "prisma" engine',
        });
      }
      if (value.binding !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["binding"],
          message: "binding names a D1 database; Postgres migrations have none",
        });
      }
    }
    if (value.config !== undefined && !isSafeRelativePath(value.config)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["config"],
        message: "config must be a relative path without .. segments",
      });
    }
    if (value.engine === "d1-sql" && !value.dir?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dir"],
        message: 'dir is required when migrations.engine is "d1-sql"',
      });
      return;
    }
    if (value.dir && !isSafeRelativePath(value.dir)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["dir"],
        message: "dir must be a relative path without .. segments",
      });
    }
  });
export type Migrations = z.infer<typeof MigrationsSchema>;

const InstallSchema = z.union([z.literal(false), z.string().min(1)]);

const PROVIDER_NAME = /^[a-z][a-z0-9-]*$/;
const PROVIDER_NAME_PROBLEM =
  "provider must start with a lowercase letter and contain only lowercase letters, digits, and hyphens";

export const ProviderNameSchema = z
  .string()
  .regex(PROVIDER_NAME, PROVIDER_NAME_PROBLEM);

/** The `capabilities` keys are provider names; one that isn't is the key's problem (see `everyKey`). */
function addProviderNameIssue(id: string, ctx: z.RefinementCtx): boolean {
  if (PROVIDER_NAME.test(id)) return false;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: [id],
    message: PROVIDER_NAME_PROBLEM,
  });
  return true;
}

/**
 * What a provider, capability or secret may say about its need (the
 * settings model, `@every-app/sdk/internal` appSettings): why the app
 * needs it and where it comes from. Everything at the top level is
 * required; what the app works without goes in an optional feature.
 */
const HttpsUrlSchema = z
  .string()
  .url()
  .refine((url) => url.startsWith("https://"), "must be an https URL");

const SettingNeedFieldsSchema = {
  /** Why the app needs it, for whoever sets it. */
  why: z.string().min(1).max(200).optional(),
  /** Where the key or client comes from. */
  docs: HttpsUrlSchema.optional(),
} satisfies Record<keyof SettingNeedFields, z.ZodTypeAny>;

/** One `providers` entry: a provider id, or the id with its need. */
const ProviderEntrySchema = z
  .object({ id: ProviderNameSchema, ...SettingNeedFieldsSchema })
  .strict();

const noDuplicateProviders = (
  providers: ReadonlyArray<string | { id: string }>,
  ctx: z.RefinementCtx,
) => {
  const seen = new Set<string>();
  providers.forEach((entry, index) => {
    const id = typeof entry === "string" ? entry : entry.id;
    if (seen.has(id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [index],
        message: "duplicate provider",
      });
    }
    seen.add(id);
  });
};

const ProvidersSchema = z
  .array(z.union([ProviderNameSchema, ProviderEntrySchema]))
  .superRefine(noDuplicateProviders);

/**
 * One capability an app asks for (docs/capabilities.md), as a stored
 * manifest holds it. The strict form is {@link capabilityEntrySchema}; a
 * stored row's `capabilities` are read with this one instead of a loosened
 * strict one, because the strict form checks each entry against the
 * catalog in a refinement, and a stored `scopes` that doesn't parse must
 * read as undeclared, never as a grant. An API-key provider or a gateway service
 * is listed with `access`; an OAuth provider with `scopes`, the
 * provider's own scope strings (docs/design/2026-11-oauth-simplify.md).
 * Approval is of the app: every call it makes may use the capability,
 * attributed to the signed-in person whose identity it forwards, or to
 * the app.
 */
const CapabilityEntryBaseSchema = z.object({
  /**
   * For an OAuth provider: the provider's own scopes the app uses, short
   * (`gmail.modify`) or in full. A person connects in the app for exactly
   * these (the Gateway adds the scopes its identity URL and a refresh
   * token need), and the Gateway refuses a token that carries more. A
   * malformed stored value reads as undeclared (the `email.inbound`
   * precedent), so the app's calls are refused instead.
   */
  scopes: z.array(z.string()).optional().catch(undefined),
  /**
   * For an API-key provider or a gateway service: what the app does with
   * it, each capability saying which levels it offers. An OAuth provider
   * takes none (its scopes are the grant); missing reads as `read`.
   */
  access: z.enum(["read", "write"]).optional(),
  ...SettingNeedFieldsSchema,
});

export const CapabilityRequestSchema = CapabilityEntryBaseSchema.passthrough();
export type CapabilityRequest = z.infer<typeof CapabilityRequestSchema>;

/**
 * Keys an OAuth entry had before each app listed the provider's own
 * scopes, each with what to write instead: refused with that message
 * rather than "unrecognized key".
 */
const REMOVED_OAUTH_KEYS = {
  access:
    "OAuth providers take no access: the scopes are the grant. Remove access.",
  background:
    "background is gone: an app may use a connection made in it at any time. Remove it.",
  optionalScopes: "optionalScopes is gone: list every scope under scopes.",
  redirectPaths:
    "redirectPaths is gone: the Gateway runs the flow; send people to connectUrl().",
} as const;

/** A key refused with `message` when present. `.optional()`: under zod 4 a key whose schema is `z.undefined()` is required. */
function refusedKey(message: string) {
  return z.undefined({ error: message }).optional();
}

/** One provider scope string, as an author writes it: one scope, printable, with no space or comma. */
const OAuthScopeSchema = z
  .string({ error: "a scope is a string" })
  .min(1, "a scope is 1 to 200 characters")
  .max(200, "a scope is 1 to 200 characters")
  .refine(
    (scope) => !/[\p{Cc}\p{Cf}]/u.test(scope),
    "a scope holds no control characters",
  )
  .refine(
    (scope) => !/[\s,]/.test(scope),
    "one scope, with no space or comma: list each scope on its own",
  );

/**
 * An OAuth entry's `scopes`: 0 to 40 of the provider's own scope strings,
 * each once. `same` gives the spelling two scopes are compared in (a
 * known provider's canonical form, so `gmail.modify` and its full URL are
 * the same scope); `needs` is the message when the list is missing.
 */
function oauthScopesSchema(needs: string, same: (scope: string) => string) {
  return z
    .array(OAuthScopeSchema, { error: needs })
    .max(MAX_OAUTH_SCOPES, `scopes lists at most ${MAX_OAUTH_SCOPES} scopes`)
    .refine(
      (list) => new Set(list.map(same)).size === list.length,
      "a scope is listed twice",
    );
}

/** An OAuth entry's `why`, required: the connect page and the operator read it. */
function oauthWhySchema(needs: string) {
  return z.string({ error: needs }).min(1, needs).max(200);
}

/**
 * An OAuth entry as an author writes it: `{ scopes, why }` (and `docs`),
 * the removed keys refused with what
 * to write instead.
 */
function oauthEntrySchema(
  label: string,
  same: (scope: string) => string = (scope) => scope,
) {
  return z
    .object({
      scopes: oauthScopesSchema(
        `${label} needs scopes: the provider's own scopes this app uses (gmail.modify), or [] for none`,
        same,
      ),
      why: oauthWhySchema(
        `${label} needs why: what the app does with the account a person connects, in one sentence`,
      ),
      docs: SettingNeedFieldsSchema.docs,
      access: refusedKey(REMOVED_OAUTH_KEYS.access),
      background: refusedKey(REMOVED_OAUTH_KEYS.background),
      optionalScopes: refusedKey(REMOVED_OAUTH_KEYS.optionalScopes),
      redirectPaths: refusedKey(REMOVED_OAUTH_KEYS.redirectPaths),
    })
    .strict();
}

/**
 * What one capability's manifest entry takes, strict (anything else is
 * unknown here; an installation's email senders aren't the manifest's,
 * `everyapp email set`, and the strict capabilities schema names the
 * command for a manifest that still lists them):
 *
 *  - an OAuth provider: `{ scopes, why }`, the provider's own scopes;
 *  - an API-key provider or a gateway service: `{ access, why }`, at a
 *    level it offers, and no `scopes`.
 *
 * Every entry also takes `docs`.
 * `lookup` is where `id` is found: the catalog, or a gateway's registry;
 * an id it doesn't have, or an AI provider's, is a programming error here
 * (the capabilities schema checks ids first).
 */
export function capabilityEntrySchema(
  id: string,
  lookup: CapabilityLookup = CATALOG,
) {
  const capability = lookup.get(id);
  if (!capability || capability.mode === "ai") {
    throw new Error(`capabilityEntrySchema: ${id} is not a capability`);
  }
  if (capability.mode === "oauth_client") {
    const rules = capability.flow;
    return oauthEntrySchema(capability.label, (scope) =>
      canonicalScope(rules, scope),
    );
  }
  const offered: readonly string[] = capability.access;
  return CapabilityEntryBaseSchema.extend({
    access: z
      .enum(["read", "write"])
      .refine(
        (level) => offered.includes(level),
        `${capability.label} offers ${offered.join(" or ")} access`,
      ),
    // A capability with one purpose takes no scopes: listing it is the
    // whole grant.
    scopes: refusedKey(
      `${capability.label} takes no scopes; list it as { access, why }`,
    ),
  }).strict();
}

/** One authored capability entry, whichever capability it is for. */
export type CapabilityEntry = z.infer<typeof CapabilityEntryBaseSchema>;

/** `capabilities` as a stored row's reader takes them ({@link CapabilityRequestSchema}). */
const StoredCapabilitiesSchema = z.record(z.string(), CapabilityRequestSchema);

/**
 * The entry of an API-key provider this validator can't look up (one
 * registered on a gateway the CLI hasn't asked yet): `access` and its
 * need. `everyapp deploy` checks the id and the level against the
 * gateway's registry once it is connected.
 */
const UnknownApiKeyEntrySchema = CapabilityEntryBaseSchema.extend({
  access: z.enum(["read", "write"], {
    error:
      "access is read or write for an API-key provider; an OAuth provider takes scopes instead",
  }),
  scopes: z.undefined().optional(),
}).strict();

/** The entry of an OAuth provider this validator can't look up: `{ scopes, why }`. */
const UnknownOAuthEntrySchema = oauthEntrySchema("This provider");

/**
 * Problems with the entry of a provider the lookup doesn't have, accepted
 * for the gateway to check: an OAuth entry (it lists `scopes`) or an
 * API-key one, never both.
 */
function unknownCapabilityEntryIssues(
  entry: unknown,
): Array<{ path: PropertyKey[]; message: string }> {
  const record =
    entry !== null && typeof entry === "object" && !Array.isArray(entry)
      ? (entry as Record<string, unknown>)
      : undefined;
  if (record && "scopes" in record && "access" in record) {
    return [
      {
        path: [],
        message:
          "an API-key provider takes access; an OAuth provider takes scopes, not both",
      },
    ];
  }
  const schema =
    record && "scopes" in record
      ? UnknownOAuthEntrySchema
      : UnknownApiKeyEntrySchema;
  const parsed = schema.safeParse(entry);
  return parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({
        path: issue.path,
        message: issue.message,
      }));
}

/** What the strict validator does with a capability id its lookup doesn't have. */
export type UnknownCapabilities = "refuse" | "accept";

/** The strict `capabilities` schema against a lookup: every id a capability it has, or (`accept`) a well-formed id it doesn't. */
function capabilitiesSchemaStrict(
  lookup: CapabilityLookup,
  unknown: UnknownCapabilities,
) {
  return z
    .record(z.string(), z.unknown())
    .superRefine((capabilities, ctx) => {
      for (const [id, entry] of Object.entries(capabilities)) {
        if (addProviderNameIssue(id, ctx)) continue;
        const capability = lookup.get(id);
        if (capability?.mode === "ai") {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [id],
            message: `${id} is an AI provider: list it under providers, not capabilities`,
          });
          continue;
        }
        if (!capability) {
          if (unknown === "refuse") {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [id],
              message: `unknown capability (the gateway offers: ${capabilityIdsOf(lookup).join(", ")})`,
            });
            continue;
          }
          for (const issue of unknownCapabilityEntryIssues(entry)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: [id, ...issue.path],
              message: issue.message,
            });
          }
          continue;
        }
        if (
          id === "email" &&
          entry !== null &&
          typeof entry === "object" &&
          "senders" in entry
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [id, "senders"],
            message: `senders moved out of the manifest: set them with \`${EMAIL_SET_COMMAND} --sender <pattern>\` in the app's directory after its first deploy`,
          });
          continue;
        }
        const parsed = capabilityEntrySchema(id, lookup).safeParse(entry);
        if (parsed.success) continue;
        for (const issue of parsed.error.issues) {
          ctx.addIssue({ ...issue, path: [id, ...issue.path] });
        }
      }
    }, everyKey)
    .transform(
      (capabilities) => capabilities as Record<string, CapabilityEntry>,
    );
}

const CapabilitiesSchemaStrict = capabilitiesSchemaStrict(CATALOG, "refuse");

const INBOUND_MOVED = `inbound is true (the Worker exports an email() handler) or left out; the addresses moved out of the manifest: set them with \`${EMAIL_SET_COMMAND} --inbound <address>\` in the app's directory after its first deploy`;

/**
 * Mail the app receives through its `email()` handler: `inbound: true`
 * declares the handler; the addresses are the installation's
 * (`apps.email_inbound`, set with `everyapp email set --inbound`, which
 * routes them).
 */
const EmailSchema = z
  .object({
    /** True when the Worker exports `email()` beside `everyApp()`'s `fetch`; `everyapp email set --inbound` routes addresses to it. */
    inbound: z.boolean({ error: INBOUND_MOVED }).optional(),
  })
  .strict();

/** What a dispatch-tier manifest may not declare; the hosted deploy API refuses it too (`manifestProblems`). */
export const DISPATCH_INBOUND_PROBLEM =
  "email.inbound: apps in a dispatch namespace don't receive mail";
export const DISPATCH_APP_TOOLS_PROBLEM =
  "apps: only organization apps with a service binding can call other apps' tools";

/**
 * Cloudflare's limits for one of the app's Workers. `cpuMs` raises the CPU
 * time an invocation may use (a Workflow step that crawls for minutes, say),
 * up to Cloudflare's 5 minutes.
 */
const WorkerLimitsSchema = z
  .object({ cpuMs: z.number().int().min(1).max(300_000).optional() })
  .strict();

/**
 * The database the app's code talks to, which its Workers read as
 * DATABASE_PROVIDER: its D1 database, or Postgres (through `hyperdrive`).
 * `region` is the cloud region the database runs in (e.g. "aws:us-east-1"),
 * where Cloudflare then places the app's Workers.
 */
const DatabaseSchema = z
  .object({
    provider: z.enum(["d1", "postgres"]),
    region: z
      .string()
      .regex(
        /^[a-z0-9]+:[a-z0-9-]+$/,
        'region must be a cloud region such as "aws:us-east-1"',
      )
      .optional(),
  })
  .strict();

/** A helper Worker's short name: kebab-case, so `<worker>--<name>` stays one name. */
const HelperWorkerNameSchema = z
  .string()
  .regex(
    /^[a-z]([a-z0-9]|-(?!-))*[a-z0-9]$|^[a-z]$/,
    "helper Worker names are kebab-case (lowercase letters, digits, single hyphens)",
  )
  .max(20);

/**
 * Helper Workers that run beside the app's Worker, e.g. one that takes a
 * memory-hungry job off it. Each is deployed as `<app worker>--<name>`,
 * private like the app: only the app's Worker reaches it, through
 * `binding` (a service binding to its default export) or the Durable
 * Objects and Workflows it defines.
 */
const HelperWorkerSchema = z
  .object({
    name: HelperWorkerNameSchema,
    binding: z.string().optional(),
    limits: WorkerLimitsSchema.optional(),
  })
  .strict();

export const AppAccessSchema = z.enum(["everyone", "admins"]);
export type AppAccess = z.infer<typeof AppAccessSchema>;

// Extra OpenAI API paths an app may opt into beyond the inference routes,
// e.g. "/v1/files". Each also covers its sub-paths.
const AiRouteSchema = z
  .string()
  .regex(
    /^\/v1(\/[a-z0-9_-]+)+$/,
    'must be an OpenAI API path such as "/v1/files"',
  );

/** `ai.chat` as an entry: the need fields alone (the Gateway's default has no id). */
const AiChatEntrySchema = z.object({ ...SettingNeedFieldsSchema }).strict();

const AiPolicySchema = z
  .object({
    /** Model ids the app may request from inference endpoints. Omitted: any. */
    models: z.array(z.string().min(1).max(200)).optional(),
    /**
     * Provider paths the app needs beyond inference (OpenAI only, e.g.
     * `/v1/files`, each covering its sub-paths). The manifest is the grant,
     * as for capabilities: deploy, install and the browser install form show
     * them. Omitted: inference only.
     */
    routes: z.array(AiRouteSchema).optional(),
    /**
     * The app needs a chat model and takes the workspace's default
     * (`/api/ai/default/…`, `aiBaseUrl()` with `createGatewayFetch()`):
     * `true`, or an entry with its `why` and `docs`. The
     * model allowlist above doesn't apply to the default route: the
     * operator chose the model. An app that needs one provider in
     * particular lists it under `providers` instead, or as well.
     */
    chat: z.union([z.boolean(), AiChatEntrySchema]).optional(),
  })
  .strict();
export type AiPolicy = z.infer<typeof AiPolicySchema>;

/** Operator text shown by `everyapp deploy` and `everyapp status`. */
const PLAIN_TEXT = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;

const EVENTS_SHAPE =
  'events is { subscribe: ["member.removed", "app.*", ...], why: "..." }: the Gateway events this app receives at everyApp(handler, { events: { on } })';

/**
 * The Gateway events the app receives (the `app` event sink): the deploy
 * makes one subscription for the app's own organization, delivered over the
 * service binding. Only the families an app may read are accepted
 * (`appSinkPatternProblem`), anything else (`*`, `token.*`, `cap.reached`,
 * `member.password_reset`) is refused.
 */
const EventsSchema = z
  .object(
    {
      subscribe: z
        .array(
          z.string().superRefine((pattern, ctx) => {
            const problem = appSinkPatternProblem(pattern);
            if (problem) ctx.addIssue({ code: "custom", message: problem });
          }),
        )
        .min(1, "events.subscribe lists at least one event type or pattern")
        .max(
          APP_SINK_PATTERNS_MAX,
          `events.subscribe lists at most ${APP_SINK_PATTERNS_MAX} patterns`,
        ),
      /** Why the app needs these events; shown by the CLI. */
      why: z
        .string()
        .min(1, "say why the app needs these events")
        .max(200)
        .regex(PLAIN_TEXT, "why is plain text: no control characters"),
    },
    {
      error: (issue) =>
        issue.code === "invalid_type" ? EVENTS_SHAPE : undefined,
    },
  )
  .strict();
export type EventsPolicy = z.infer<typeof EventsSchema>;

/** An app id: kebab-case, the app hostname's first DNS label. */
const AppIdSchema = z
  .string()
  .min(1)
  .regex(
    /^[a-z]([a-z0-9-]*[a-z0-9])?$/,
    "id must be kebab-case (lowercase, digits, hyphens)",
  );

/** Exact local names and risks only. Stored grants follow the same rules. */
const AppToolGrantsSchema = z.record(
  AppIdSchema.max(63).refine((id) => !isReservedAppId(id), "reserved app id"),
  z.strictObject({
    tools: z
      .record(z.string().regex(TOOL_NAME_PATTERN), z.enum(TOOL_RISKS))
      .refine(
        (tools) => Object.keys(tools).length > 0,
        "list at least one app tool",
      ),
    why: z
      .string()
      .min(1)
      .max(200)
      .regex(PLAIN_TEXT)
      .regex(/\S/, "say why the app needs these tools"),
  }),
);

/** The manifest's fields that take no lookup; {@link manifestSchemaStrict} adds the rest. */
const MANIFEST_FIELDS = {
  /** Stable app id, kebab-case. Used in the app hostname's first DNS label. */
  id: AppIdSchema,
  /**
   * The ids the app was deployed under before (a rename,
   * docs/design/2026-11-app-rename.md). A deploy whose `id` isn't registered
   * yet while one of these is moves that app to `id`: its Worker,
   * resources and Gateway state stay, and each listed id's hostname keeps
   * answering (page loads redirect to the new host; bearer and non-GET
   * requests are served there as before) until the id leaves this list.
   * Default: none.
   */
  previousIds: z.array(AppIdSchema).optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  /**
   * The app's launcher icon: the path of an SVG the app serves (e.g.
   * "/everyapp-icon.svg" from its public directory), which the gateway's
   * app library shows instead of the app's favicon. The app draws the
   * whole tile; the library only rounds its corners. Unset: the favicon.
   */
  icon: z
    .string()
    .regex(
      /^(\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*\.svg$/,
      'icon must be the path of an SVG the app serves, such as "/everyapp-icon.svg"',
    )
    .optional(),
  /** Optional Cloudflare Workers compatibility date override. */
  compatibilityDate: CompatibilityDateSchema.optional(),
  /** The database the app's code talks to (DATABASE_PROVIDER). */
  database: DatabaseSchema.optional(),
  /** Cloudflare's limits for the app's own Worker (`workers` set theirs). */
  limits: WorkerLimitsSchema.optional(),
  /**
   * Static files of the Worker's asset bundle anyone may fetch (favicons,
   * a web manifest, built `/assets/**`): path globs with `public[].path`'s
   * syntax and safety rules, GET and HEAD only. The gateway forwards a
   * match with no identity and no public marker, so the asset server
   * answers it and the Worker, behind `everyApp()`, refuses it. Default:
   * none.
   */
  publicAssets: z
    .array(z.string())
    .max(
      MAX_PUBLIC_ASSETS,
      `publicAssets: at most ${MAX_PUBLIC_ASSETS} patterns; use a glob such as "/icons/**"`,
    )
    .optional(),
  /** Provider APIs this app may call through the gateway. Default: none. */
  providers: ProvidersSchema.optional(),
  /** Limits on what the app may do through the gateway's AI proxy. */
  ai: AiPolicySchema.optional(),
  /**
   * Mail the app's `email()` handler receives: `inbound: true` declares
   * the handler; `everyapp email set --inbound` routes addresses to it.
   */
  email: EmailSchema.optional(),
  /**
   * Who can open the app once it is first registered. "admins" (the
   * default): the organization's owners and admins, who open every app;
   * "everyone": the app is available to everyone, future members
   * included. Redeploys never change access; admins manage it in the
   * gateway UI afterwards.
   */
  access: AppAccessSchema.optional(),
  /** Shell command that builds the app for production. Default: `cf build` (`--mode production` without Vite). */
  build: z.string().min(1).optional(),
  /** Shell command that starts the app dev server for `everyapp dev`. Default: `cf dev`. */
  dev: z.string().min(1).optional(),
  /** Dependency install command; false skips install; omitted auto-detects. */
  install: InstallSchema.optional(),
  /** Database migration strategy for the app's D1 database. */
  migrations: MigrationsSchema.optional(),
  /**
   * The Gateway events the app receives: see {@link EventsSchema}. Left
   * out (the default), none.
   */
  events: EventsSchema.optional(),
  apps: AppToolGrantsSchema.optional(),
};

export const PublicRouteSchemaStrict = PublicRouteSchema.strict();
/** A D1, KV, R2 or Workflow binding: the name the Worker reads from `env`. */
const BindingNameSchema = z
  .string()
  .regex(
    /^[A-Za-z_][A-Za-z0-9_]*$/,
    "binding names must be JavaScript identifiers",
  );

/**
 * A queue's binding, which names its queue (`<worker>--<binding>`,
 * lowercased with `_` as `-`): an identifier that doesn't end in `_`,
 * since Cloudflare refuses a queue name ending in a hyphen.
 */
const QueueBindingNameSchema = BindingNameSchema.refine(
  (name) => !name.endsWith("_"),
  "a queue's binding can't end with _ (its queue's name would end with a hyphen, which Cloudflare refuses)",
);

/**
 * An AI Gateway's binding: a JavaScript identifier whose underscores each
 * sit between letters or digits, since it becomes the end of the gateway's
 * id, where Cloudflare allows single hyphens only ({@link aiGatewayIdFor}).
 */
const AiGatewayBindingNameSchema = z
  .string()
  .regex(
    /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*$/,
    "an AI Gateway's binding is letters and digits joined by single underscores (it ends the gateway's id, which takes single hyphens only)",
  );

/**
 * The app's own secrets, each by name or as an entry with its need:
 * identifiers, each once, none the deploy
 * sets itself, and none of the Gateway's settings, which an app reaches
 * through `providers` and `capabilities` rather than holding its own copy
 * (and which `everyapp secret set` would set on the Gateway). Both rules
 * read the name without regard to case. A name that is also one of the
 * app's bindings is refused by {@link validateManifestStrict}, which sees
 * the whole manifest.
 */
/** The placeholders a feature's steps and a value's `how` may hold, filled with real URLs where they are shown. */
export const SETUP_PLACEHOLDERS = ["appUrl", "gatewayUrl"] as const;

/** Setup text (a step, a `how`): plain text, each `{name}` one of {@link SETUP_PLACEHOLDERS}. */
function setupTextSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(PLAIN_TEXT, "is one line of text, with no control characters")
    .superRefine((text, ctx) => {
      for (const [, name] of text.matchAll(/\{([^{}]*)\}/g)) {
        if (!(SETUP_PLACEHOLDERS as readonly string[]).includes(name!)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `{${name}} isn't a placeholder; use {appUrl} or {gatewayUrl}, or drop the braces`,
          });
        }
      }
    });
}

/** Where one of the app's own values lives and what permission it needs. */
const HowSchema = setupTextSchema(200);

/** `generate` and `file` together: a generated value is never a file. */
function refuseGeneratedFile(
  entry: { generate?: boolean | undefined; file?: boolean | undefined },
  ctx: z.RefinementCtx,
): void {
  if (entry.generate && entry.file) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["file"],
      message: "a generated secret isn't a file; drop generate or file",
    });
  }
}

/** What a secret in a feature takes: the feature says why. */
const FeatureSecretFieldsSchema = {
  name: BindingNameSchema,
  how: HowSchema.optional(),
  /** `everyapp configure` makes it when unset: 32 random bytes, base64url. */
  generate: z.boolean().optional(),
  /** The value is a file's contents (a .pem); the prompt takes its path. */
  file: z.boolean().optional(),
};

const SecretEntrySchemaStrict = z
  .object({ ...FeatureSecretFieldsSchema, ...SettingNeedFieldsSchema })
  .strict()
  .superRefine(refuseGeneratedFile);

const FeatureSecretEntrySchemaStrict = z
  .object(FeatureSecretFieldsSchema)
  .strict()
  .superRefine(refuseGeneratedFile);

/**
 * The provider a gateway registered (a lookup's id outside the catalog)
 * whose settings include `name`, as {@link gatewaySettingOwner} names a
 * catalog provider's.
 */
function registeredSettingOwner(
  lookup: CapabilityLookup | undefined,
  name: string,
): { kind: "capability"; id: string } | null {
  if (!lookup) return null;
  for (const id of lookup.ids()) {
    if (isCapabilityId(id)) continue;
    const capability = lookup.get(id);
    if (capability && capabilitySettings(capability).includes(name)) {
      return { kind: "capability", id };
    }
  }
  return null;
}

/**
 * The strict `secrets` schema. With a gateway's registry (`lookup`), a
 * setting one of its registered providers holds is a Gateway setting too,
 * refused in the same words as the catalog's.
 */
function appSecretsSchemaStrict(lookup?: CapabilityLookup) {
  return z
    .array(z.union([BindingNameSchema, SecretEntrySchemaStrict]))
    .max(100)
    .superRefine((entries, ctx) => {
      const seen = new Set<string>();
      entries.forEach((entry, index) => {
        const name = typeof entry === "string" ? entry : entry.name;
        const issue = (message: string) =>
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message });
        if (seen.has(name)) issue(`duplicate secret ${name}`);
        seen.add(name);
        const refused = ownNameRefusal(name, "secret", lookup);
        if (refused) issue(refused);
      });
    });
}

/**
 * Why `name` can't be one of the app's own secrets or settings (`what`),
 * or null when it can: not a name the deploy sets, not a sign-in
 * provider's or any other Gateway setting (with a gateway's registry, one
 * a registered provider holds counts too: a remote MCP app's
 * `<APPID>_MCP_TOKEN` among them). Read
 * without regard to case.
 */
function ownNameRefusal(
  name: string,
  what: "secret" | "setting",
  lookup?: CapabilityLookup,
): string | null {
  if (isReservedAppSecretName(name)) {
    return `${name} is set by everyapp itself (${RESERVED_APP_SECRET_NAMES_TEXT})`;
  }
  const upper = name.toUpperCase();
  if (isSignInSettingName(upper)) {
    return `${name} is a sign-in provider's setting name (every <ID>_SIGNIN_<FIELD> name is the Gateway's, set with \`everyapp signin add\`); give the app's ${what} another name`;
  }
  const registered = isSettableGatewaySetting(upper)
    ? null
    : registeredSettingOwner(lookup, upper);
  if (!isSettableGatewaySetting(upper) && !registered) return null;
  const owner = registered ?? gatewaySettingOwner(upper);
  const instead = owner
    ? `list \`${owner.id}\` under ${owner.kind === "provider" ? "providers" : "capabilities"} instead`
    : `give the app's ${what} another name`;
  return `${name} is a Gateway setting, which \`everyapp secret set ${upper}\` sets on the Gateway for every app; ${instead}`;
}

const AppSecretsSchemaStrict = appSecretsSchemaStrict();

/**
 * One of the app's plain settings, as an author writes it: a value that
 * isn't a secret and differs per install (a PostHog host, a region),
 * held on the app's Workers like a secret and read from `env`. `why` is
 * required: whoever installs the app is asked for it.
 */
const SettingValueFieldsSchema = {
  name: BindingNameSchema,
  how: HowSchema.optional(),
  type: z.enum(["text", "url", "number", "boolean"]).optional(),
  values: z.array(z.string().trim().min(1).max(200)).min(2).max(50).optional(),
  default: z.string().trim().min(1).max(1000).optional(),
};

/** A plain setting's value rules: `values` for text only, each once, a default it takes. */
function checkSettingValue(
  entry: {
    type?: "text" | "url" | "number" | "boolean" | undefined;
    values?: string[] | undefined;
    default?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (entry.values && entry.type && entry.type !== "text") {
      issue(
        "values",
        `values lists what a text setting may be; drop type "${entry.type}" or values`,
      );
      return;
    }
    if (entry.values && new Set(entry.values).size !== entry.values.length) {
      issue("values", "each value once");
    }
    if (entry.default !== undefined) {
      const problem = settingValueProblem(
        {
          type: entry.type ?? "text",
          ...(entry.values ? { values: entry.values } : {}),
        },
        entry.default,
      );
      if (problem)
        issue(
          "default",
          `the default isn't a value the setting takes: ${problem}`,
        );
    }
  }
}

const SettingEntrySchemaStrict = z
  .object({
    ...SettingValueFieldsSchema,
    why: z.string().min(1).max(200),
    docs: HttpsUrlSchema.optional(),
  })
  .strict()
  .superRefine(checkSettingValue);

/** A plain setting in a feature: the feature says why. */
const FeatureSettingEntrySchemaStrict = z
  .object(SettingValueFieldsSchema)
  .strict()
  .superRefine(checkSettingValue);

/** The strict `settings` schema: the same name rules as `secrets`, each once. */
function appSettingsSchemaStrict(lookup?: CapabilityLookup) {
  return z
    .array(SettingEntrySchemaStrict)
    .max(100)
    .superRefine((entries, ctx) => {
      const seen = new Set<string>();
      entries.forEach((entry, index) => {
        const issue = (message: string) =>
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [index], message });
        if (seen.has(entry.name)) issue(`duplicate setting ${entry.name}`);
        seen.add(entry.name);
        const refused = ownNameRefusal(entry.name, "setting", lookup);
        if (refused) issue(refused);
      });
    });
}

const AppSettingsSchemaStrict = appSettingsSchemaStrict();

/** The most features a manifest declares. */
const MAX_FEATURES = 20;

/**
 * One feature as an author writes it (`features.<id>`): a named group of
 * the app's own secrets and settings and the Gateway capabilities and
 * providers it needs, with numbered setup steps. `required: true` keeps
 * the app closed until it is set; an optional one (the default) is all or
 * nothing. {@link assertFeaturesAreConsistent} checks it against the rest
 * of the manifest.
 */
const FeatureSchemaStrict = z
  .object({
    /** What people read: "GitHub". */
    name: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .regex(PLAIN_TEXT, "is one line of text"),
    required: z.boolean().optional(),
    /** What it gives the app, in one sentence. */
    why: z.string().trim().min(1).max(200),
    /** Short Markdown lines, numbered where they are shown. */
    steps: z.array(setupTextSchema(500)).max(20).optional(),
    settings: z.array(FeatureSettingEntrySchemaStrict).max(50).optional(),
    secrets: z
      .array(z.union([BindingNameSchema, FeatureSecretEntrySchemaStrict]))
      .max(50)
      .optional(),
    /** Capabilities it needs, by id, each declared under `capabilities` too. */
    capabilities: z.array(z.string().min(1)).max(20).optional(),
    /** AI providers it needs, by id, each declared under `providers` too. */
    providers: z.array(z.string().min(1)).max(20).optional(),
  })
  .strict();

// The id is checked here rather than as the record's key schema, whose
// refusal ("Invalid key in record") wouldn't say what an id is.
const FeaturesSchemaStrict = z
  .record(z.string(), FeatureSchemaStrict)
  .superRefine((features, ctx) => {
    const ids = Object.keys(features);
    if (ids.length > MAX_FEATURES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `at most ${MAX_FEATURES} features`,
      });
    }
    for (const id of ids) {
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [id],
          message:
            "a feature id is a lowercase slug (a-z, 0-9 and -, starting with a letter, at most 40 characters)",
        });
      }
    }
  });

/**
 * A Vectorize index as an author writes it: `{ name, dimensions, metric }`
 * or `{ name, preset }`, never both. An index can't be reshaped once
 * created, so the deploy compares the two (`VECTORIZE_CONFIG_MISMATCH`).
 */
const VectorizeResourceSchemaStrict = VectorizeResourceSchema.extend({
  name: BindingNameSchema,
  dimensions: z
    .number()
    .int(`a Vectorize index's dimensions are a whole number`)
    .min(
      VECTORIZE_DIMENSIONS.min,
      `a Vectorize index has ${VECTORIZE_DIMENSIONS.min} to ${VECTORIZE_DIMENSIONS.max} dimensions`,
    )
    .max(
      VECTORIZE_DIMENSIONS.max,
      `a Vectorize index has ${VECTORIZE_DIMENSIONS.min} to ${VECTORIZE_DIMENSIONS.max} dimensions`,
    )
    .optional(),
  metric: z.enum(VECTORIZE_METRICS).optional(),
  preset: z.enum(VECTORIZE_PRESETS).optional(),
})
  .strict()
  .superRefine((entry, ctx) => {
    const sized = entry.dimensions !== undefined || entry.metric !== undefined;
    if (entry.preset !== undefined && sized) {
      ctx.addIssue({
        code: "custom",
        message: `${entry.name}: a preset sets the index's dimensions and metric itself; give either preset, or dimensions and metric`,
      });
    } else if (
      entry.preset === undefined &&
      (entry.dimensions === undefined || entry.metric === undefined)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${entry.name} needs dimensions and metric (e.g. 768 and "cosine"), or a preset (e.g. "@cf/baai/bge-base-en-v1.5")`,
      });
    }
  });

/**
 * One address, as a `send_email` binding's lists take it: no `*`, so a
 * sender pattern (`*@<domain>`, as `everyapp email set --sender` takes)
 * isn't mistaken for one.
 */
const EMAIL_ADDRESS =
  /^[A-Za-z0-9.!#$%&'+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const EmailAddressSchema = z
  .string()
  .max(254, "an email address is at most 254 characters")
  .regex(
    EMAIL_ADDRESS,
    "must be an email address such as noreply@example.com, not a pattern",
  );
const EmailAddressListSchema = z
  .array(EmailAddressSchema)
  .min(1, "list at least one address, or leave the list out");

/**
 * Why an entry names its senders: without the list Cloudflare's binding
 * sends as any address on the account's Email Sending domains, the
 * Gateway's own sender (invitations, resets) included.
 */
const SENDERS_REQUIRED =
  "list the addresses the binding may send as: without allowedSenderAddresses it could send as any address on the account's Email Sending domains, the Gateway's own sender included";

/**
 * A `send_email` binding's entry: an identifier, the senders it may use
 * (required, at least one), addresses as addresses, and one destination or
 * a list of them, never both (Cloudflare's `SendEmailDestinationOptions`).
 */
const SendEmailResourceSchemaStrict = SendEmailResourceSchema.extend({
  name: BindingNameSchema,
  allowedSenderAddresses: z
    .array(EmailAddressSchema, {
      error: (issue) =>
        issue.input === undefined ? SENDERS_REQUIRED : undefined,
    })
    .min(1, SENDERS_REQUIRED),
  destinationAddress: EmailAddressSchema.optional(),
  allowedDestinationAddresses: EmailAddressListSchema.optional(),
})
  .strict()
  .refine(
    (entry) =>
      entry.destinationAddress === undefined ||
      entry.allowedDestinationAddresses === undefined,
    {
      message:
        "destinationAddress and allowedDestinationAddresses can't both be set: one destination, or a list of them",
      path: ["allowedDestinationAddresses"],
    },
  );

const PIPELINE_FIELD_TYPES = [
  "string",
  "int32",
  "int64",
  "float32",
  "float64",
  "bool",
  "timestamp",
  "json",
  "binary",
] as const;

const IcebergNameSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9_]{0,63}$/,
    "Iceberg namespace and table names are lowercase letters, digits and underscores, starting with a letter, at most 64 characters",
  );

const PipelineResourceSchemaStrict = z
  .object({
    name: BindingNameSchema.max(
      53,
      "a pipeline's binding is at most 53 characters, so the pipeline named after the Worker fits Cloudflare's 128",
    ),
    bucket: BindingNameSchema,
    namespace: IcebergNameSchema,
    table: IcebergNameSchema,
    schema: z
      .array(
        z
          .object({
            name: z
              .string()
              .regex(
                /^[A-Za-z_][A-Za-z0-9_]*$/,
                "a stream column's name is letters, digits and underscores, not starting with a digit",
              ),
            type: z.enum(PIPELINE_FIELD_TYPES),
            required: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1, "a pipeline's schema has at least one column"),
    rolling: z
      .object({
        intervalSeconds: z
          .number()
          .int()
          .min(
            60,
            "rolling.intervalSeconds is at least 60 (Cloudflare's minimum)",
          )
          .optional(),
        fileSizeMb: z
          .number()
          .int()
          .min(5, "rolling.fileSizeMb is at least 5 (Cloudflare's minimum)")
          .optional(),
      })
      .strict()
      .optional(),
    rowGroupMb: z.number().int().positive().optional(),
  })
  .strict();

/** Cloudflare resources the app's Workers bind, which the deploy provisions. */
export const ResourcesSchemaStrict = z
  .object({
    d1: z.array(BindingNameSchema).optional(),
    kv: z.array(BindingNameSchema).optional(),
    /**
     * R2 buckets, by binding, which every one of the app's Workers binds:
     * `R2` is named after the app's Worker, any other binding
     * `<worker>--<binding>` ({@link bucketNameFor}).
     */
    r2: z
      .array(
        z.union([
          BindingNameSchema,
          z
            .object({
              name: BindingNameSchema,
              catalog: z.object({}).strict(),
              sql: z.literal(true).optional(),
            })
            .strict(),
        ]),
      )
      .refine(
        (entries) => entries.filter((e) => typeof e !== "string").length <= 1,
        "only one Basin catalog per app",
      )
      .optional(),
    /**
     * Workers AI, by binding (`["AI"]`), which every one of the app's
     * Workers binds: account-wide inference billed to the account, nothing
     * to create. The Gateway's `workers-ai` provider is the brokered path.
     */
    ai: z.array(BindingNameSchema).optional(),
    /**
     * Browser Rendering, by binding (`["BROWSER"]`), which every one of the
     * app's Workers binds: a headless Chrome the account runs, nothing to
     * create (Workers Paid).
     */
    browser: z.array(BindingNameSchema).optional(),
    /**
     * Cloudflare Images, by binding (`["IMAGES"]`), which every one of the
     * app's Workers binds: resizing, transforming and reading images in the
     * Worker, nothing to create.
     */
    images: z.array(BindingNameSchema).optional(),
    /**
     * Analytics Engine datasets, by binding, which every one of the app's
     * Workers writes to: nothing to create (a dataset exists once written
     * to), nothing to delete (Cloudflare has none; data expires after 90
     * days).
     */
    analyticsEngine: z
      .array(
        AnalyticsEngineResourceSchema.extend({
          // A Worker name is at most 63 characters, so the default dataset,
          // `<worker>--<binding>`, fits Cloudflare's 128 with one this long.
          name: BindingNameSchema.max(
            63,
            `Analytics Engine binding names are at most 63 characters, so the dataset named after the Worker fits Cloudflare's ${MAX_DATASET_NAME_LENGTH}`,
          ),
          dataset: z
            .string()
            .regex(
              new RegExp(`^[A-Za-z0-9_-]{1,${MAX_DATASET_NAME_LENGTH}}$`),
              `dataset names are letters, digits, dashes and underscores, at most ${MAX_DATASET_NAME_LENGTH} characters (Cloudflare's rule)`,
            )
            .optional(),
        }).strict(),
      )
      .optional(),
    /**
     * Cloudflare Artifacts, by binding (`[{ name: "MEMORY" }]`), which every
     * one of the app's Workers binds: git repos in the namespace
     * `<worker>--<binding>`, nothing to create (Artifacts makes the
     * namespace with its first repo). `delete --purge` deletes its repos.
     */
    artifacts: z
      .array(
        ArtifactsResourceSchema.extend({
          name: BindingNameSchema.refine(
            (name) => !name.endsWith("_"),
            "an Artifacts binding can't end with _ (its namespace's name would end with a hyphen, which Cloudflare refuses)",
          ),
        }).strict(),
      )
      .optional(),
    /** Durable Objects exported by the worker (binding name + class). */
    durableObjects: z.array(ClassResourceSchema.strict()).optional(),
    /**
     * Workflows the worker defines (binding name + class). Each is named
     * after the app's Worker in the account, `<worker>--<binding>`.
     */
    workflows: z
      .array(ClassResourceSchema.extend({ name: BindingNameSchema }).strict())
      .optional(),
    /** Hyperdrive configs to a Postgres database the app owns. */
    hyperdrive: z
      .array(
        HyperdriveResourceSchema.extend({ name: BindingNameSchema }).strict(),
      )
      .optional(),
    /** Cloudflare Queues, by binding, with their consumers. */
    queues: z
      .array(
        QueueResourceSchema.extend({
          name: QueueBindingNameSchema,
          consumer: z
            .union([
              z.literal(true),
              QueueConsumerSchema.extend({
                maxBatchSize: z.number().int().positive().optional(),
                maxBatchTimeout: z.number().nonnegative().optional(),
                maxRetries: z.number().int().nonnegative().optional(),
                maxConcurrency: z
                  .number()
                  .int()
                  .positive()
                  .nullable()
                  .optional(),
                retryDelay: z.number().int().nonnegative().optional(),
                visibilityTimeoutMs: z.number().int().nonnegative().optional(),
              }).strict(),
            ])
            .optional(),
        }).strict(),
      )
      .optional(),
    /** Vectorize indexes, by binding, which every one of the app's Workers binds. */
    vectorize: z.array(VectorizeResourceSchemaStrict).optional(),
    pipelines: z.array(PipelineResourceSchemaStrict).optional(),
    /** AI Gateways of the app's own, by binding ({@link aiGatewayIdFor}). */
    aiGateway: z
      .array(
        AiGatewayResourceSchema.extend({
          name: AiGatewayBindingNameSchema,
        }).strict(),
      )
      .optional(),
    /** Cloudflare `send_email` bindings, by binding, with the addresses each may use. */
    sendEmail: z.array(SendEmailResourceSchemaStrict).optional(),
    /**
     * Secrets Store secrets, by binding (`[{ name: "STRIPE_KEY" }]`), which
     * every one of the app's Workers binds (`await env.STRIPE_KEY.get()`):
     * each a secret in the account's store, named `<worker>--<binding>`.
     */
    secretsStore: z
      .array(
        SecretsStoreResourceSchema.extend({ name: BindingNameSchema }).strict(),
      )
      .optional(),
  })
  .strict();
export type Resources = z.infer<typeof ResourcesSchemaStrict>;
/** How the strict validator looks capability ids up ({@link validateManifestStrict}). */
export interface StrictManifestOptions {
  /** Where capability ids are found: the catalog alone by default, or a gateway's registry. */
  capabilities?: CapabilityLookup;
  /** What to do with an id the lookup doesn't have: refuse it (the default), or accept a well-formed entry for the gateway to check. */
  unknownCapabilities?: UnknownCapabilities;
}

function manifestSchemaStrict(options: StrictManifestOptions = {}) {
  const capabilities =
    options.capabilities === undefined &&
    (options.unknownCapabilities ?? "refuse") === "refuse"
      ? CapabilitiesSchemaStrict
      : capabilitiesSchemaStrict(
          options.capabilities ?? CATALOG,
          options.unknownCapabilities ?? "refuse",
        );
  return z
    .object({
      ...MANIFEST_FIELDS,
      /** Cloudflare resources the worker binds. Provisioned by the CLI. */
      resources: ResourcesSchemaStrict.optional(),
      /** Helper Workers deployed beside the app's Worker. Default: none. */
      workers: z
        .array(
          HelperWorkerSchema.extend({
            binding: BindingNameSchema.optional(),
          }).strict(),
        )
        .optional(),
      /** Routes reachable without an authenticated session. Default: none. */
      public: z.array(PublicRouteSchemaStrict).optional(),
      /**
       * Third-party APIs the gateway calls for this app with keys or OAuth
       * clients it holds, e.g. `dataforseo: { access: "read" }` or
       * `"google-workspace": { scopes: ["gmail.modify"], why }`. Default: none.
       */
      capabilities: capabilities.optional(),
      /**
       * The app's own secrets (an API key it calls out with), which
       * `everyapp secret set <NAME>` sets on its Workers: each by name, or as
       * `{ name, why, docs, how, generate, file }`. Default: none.
       */
      secrets: (options.capabilities
        ? appSecretsSchemaStrict(options.capabilities)
        : AppSecretsSchemaStrict
      ).optional(),
      /**
       * The app's plain settings: values that aren't secrets and differ per
       * install (a PostHog host, a region), set like its secrets with
       * `everyapp configure <app>` and read from `env`: each
       * `{ name, why, how?, type?, values?, default?, docs? }`.
       * Default: none.
       */
      settings: (options.capabilities
        ? appSettingsSchemaStrict(options.capabilities)
        : AppSettingsSchemaStrict
      ).optional(),
      /**
       * What the app needs set, grouped, with setup steps: feature id →
       * `{ name, required?, why, steps?, settings?, secrets?,
       * capabilities?, providers? }`. Default: none.
       */
      features: FeaturesSchemaStrict.optional(),
    })
    .strict();
}

export const ManifestSchemaStrict = manifestSchemaStrict();
export type EveryAppManifest = z.infer<typeof ManifestSchemaStrict>;

/**
 * A stored manifest as a row's reader takes it: what the strict schema
 * says, with unknown keys kept and value rules left out ({@link loosen}),
 * so a row registered by another everyapp still routes. Its
 * `capabilities` and `apps` retain their grant schemas, never
 * loosened: what they grant is read exactly. `email.inbound` that isn't a
 * boolean (the address list rows held before 2026-10-19) reads as
 * undeclared, so such a row still routes.
 */
export const ManifestSchema = loosen(
  ManifestSchemaStrict.omit({ capabilities: true, apps: true, email: true }),
).extend({
  capabilities: StoredCapabilitiesSchema.optional(),
  apps: AppToolGrantsSchema.optional(),
  email: z
    .object({ inbound: z.boolean().optional().catch(undefined) })
    .catchall(z.unknown())
    .optional(),
});
export type Manifest = z.infer<typeof ManifestSchema>;

/**
 * `schema` with every object open to unknown keys, every enum taking any
 * string, and every refinement and value rule (`.min`, `.regex`,
 * `.refine`) left out: the types and shapes alone. Derives the stored
 * rows' reader from the strict schema.
 */
function loosen<T extends z.ZodType>(schema: T): T {
  const node = schema as unknown as z.core.$ZodType;
  const def = node._zod.def as z.core.$ZodTypeDef & Record<string, unknown>;
  const clone = (patch: Record<string, unknown>) =>
    (schema as unknown as { clone(def: unknown): T }).clone({
      ...def,
      ...patch,
      checks: [],
    });
  switch (def.type) {
    case "object": {
      const shape = def["shape"] as Record<string, z.ZodType>;
      return clone({
        shape: Object.fromEntries(
          Object.entries(shape).map(([key, child]) => [key, loosen(child)]),
        ),
        catchall: z.unknown(),
      });
    }
    case "array":
      return clone({ element: loosen(def["element"] as z.ZodType) });
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
      return clone({ innerType: loosen(def["innerType"] as z.ZodType) });
    case "union":
      return clone({ options: (def["options"] as z.ZodType[]).map(loosen) });
    case "record":
      return clone({ valueType: loosen(def["valueType"] as z.ZodType) });
    case "pipe":
      return clone({
        in: loosen(def["in"] as z.ZodType),
        out: loosen(def["out"] as z.ZodType),
      });
    case "enum":
      return z.string() as unknown as T;
    default:
      return clone({});
  }
}

/** Reserved internal namespace. Nothing under it may ever be public. */
export const EVERYAPP_INTERNAL_PREFIX = "/__everyapp";

/**
 * App ids the platform keeps: "everyapp" prefixes the gateway's own MCP tools
 * (`everyapp_<tool>`), so no app may register under it.
 */
const RESERVED_APP_IDS: readonly string[] = ["everyapp"];

export function isReservedAppId(id: string): boolean {
  return RESERVED_APP_IDS.includes(id);
}

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestError";
  }
}

/**
 * Each problem a parse found as `<path>: <message>`, the path dotted
 * (`capabilities.email.access`) or `(root)`. zod 4's path is a
 * `PropertyKey[]`, so each segment is stringified rather than joined.
 */
function describeIssues(issues: readonly z.core.$ZodIssue[]): string {
  return issues
    .map(
      (issue) =>
        `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`,
    )
    .join("; ");
}

/**
 * Read a stored manifest (an `apps` row's) with {@link ManifestSchema}, and
 * still refuse what the perimeter must never serve: a catch-all or
 * internal-prefix public route, an unsafe public asset or bearer route.
 * Throws {@link ManifestError}. What is written is checked with
 * {@link validateManifestStrict}.
 */
export function validateManifest(input: unknown): Manifest {
  const parsed = ManifestSchema.safeParse(input);
  if (!parsed.success) {
    throw new ManifestError(
      `Invalid manifest: ${describeIssues(parsed.error.issues)}`,
    );
  }
  const manifest = parsed.data;

  assertOtherApps(manifest);
  for (const route of manifest.public ?? []) {
    assertPublicPathIsSafe(route.path);
  }
  for (const path of manifest.publicAssets ?? []) {
    assertPublicPathIsSafe(path, PUBLIC_ASSET_LABEL);
  }
  assertBearerRoutesAreSafe(manifest);
  return manifest;
}

function assertOtherApps(manifest: Manifest): void {
  for (const id of Object.keys(manifest.apps ?? {})) {
    if (id === manifest.id || manifest.previousIds?.includes(id)) {
      throw new ManifestError(
        `Invalid manifest: apps.${id}: an app cannot call its own tools`,
      );
    }
  }
}

/** How a `publicAssets` pattern is named in a refusal. */
const PUBLIC_ASSET_LABEL = "publicAssets: pattern";
/**
 * A bearer route (`public: [{ path, bearer: true }]`) obeys the public-route
 * safety rules (checked with the others), names no `methods` (it answers
 * every method, to a bearer only), is never `/mcp` nor covers it (the
 * host's `/mcp` stays private and behind Access), and its path
 * isn't also an anonymous public route or a public asset pattern: a path
 * is served to anyone, or to a bearer only, never both. Checked at
 * registration and at author time alike, so a stored row can't widen what
 * the perimeter lets a cookie reach.
 */
function assertBearerRoutesAreSafe(manifest: {
  public?: PublicRoute[];
  publicAssets?: string[];
}): void {
  const anonymous = new Set([
    ...(manifest.public ?? [])
      .filter((route) => !route.bearer)
      .map((route) => route.path),
    ...(manifest.publicAssets ?? []),
  ]);
  for (const route of manifest.public ?? []) {
    if (!route.bearer) continue;
    const { path } = route;
    if (route.methods) {
      throw new ManifestError(
        `Invalid everyapp.config: public: ${path} is a bearer route, which answers every method; drop its methods`,
      );
    }
    const covers =
      isMcpPath(path) ||
      matchPublicRoute([{ path, methods: ["GET"] }], "GET", "/mcp").public;
    if (covers) {
      throw new ManifestError(
        `Invalid everyapp.config: public: ${path} can't be a bearer route${isMcpPath(path) ? "" : " (it covers /mcp)"}; /mcp stays private on an app host`,
      );
    }
    if (anonymous.has(path)) {
      throw new ManifestError(
        `Invalid everyapp.config: public: ${path} is both a bearer route and open to anyone; a path is open to anyone or to a bearer only, not both`,
      );
    }
  }
}

/**
 * `previousIds` names other ids, each once, none the platform's: an id
 * listed twice, or the app's own, would say nothing a rename can act on.
 */
function assertPreviousIds(manifest: EveryAppManifest): void {
  const seen = new Set<string>();
  for (const previous of manifest.previousIds ?? []) {
    if (previous === manifest.id) {
      throw new ManifestError(
        `Invalid everyapp.config: previousIds: "${previous}" is the app's id; list only the ids it had before`,
      );
    }
    if (seen.has(previous)) {
      throw new ManifestError(
        `Invalid everyapp.config: previousIds: "${previous}" is listed twice`,
      );
    }
    if (isReservedAppId(previous)) {
      throw new ManifestError(
        `Invalid everyapp.config: previousIds: "${previous}" is reserved for the platform`,
      );
    }
    seen.add(previous);
  }
}

/**
 * Refuse a `publicAssets` pattern that is `/mcp`, under it, or covers it
 * (`/:page`): the host's `/mcp` is never a static file.
 */
function assertPublicAssetsSkipMcp(manifest: EveryAppManifest): void {
  for (const path of manifest.publicAssets ?? []) {
    const covers = PUBLIC_ASSET_METHODS.some(
      (method) =>
        matchPublicRoute([{ path, methods: [method] }], method, "/mcp").public,
    );
    if (isMcpPath(path) || covers) {
      throw new ManifestError(
        `Invalid everyapp.config: publicAssets: ${path} can't be a public asset${isMcpPath(path) ? "" : " (it covers /mcp)"}; /mcp is never a static file`,
      );
    }
  }
}

/**
 * Parse and strictly validate a manifest: an author's everyapp.config.ts,
 * and every registration. Unknown keys and every value rule fail here; a
 * stored row is read with {@link validateManifest}.
 */
export function validateManifestStrict(
  input: unknown,
  options: StrictManifestOptions = {},
): EveryAppManifest {
  const parsed = manifestSchemaStrict(options).safeParse(input);
  if (!parsed.success) {
    throw new ManifestError(
      `Invalid everyapp.config: ${describeIssues(parsed.error.issues)}`,
    );
  }
  const manifest = parsed.data;
  // A secret named like one of the app's bindings would only fail at
  // upload, or shadow the binding.
  const bindings = bindingNamesOf(manifest);
  const taken = secretNames(manifest).find((name) => bindings.has(name));
  if (taken) {
    throw new ManifestError(
      `Invalid everyapp.config: secrets: ${taken} is one of the app's bindings; pick another name for the secret`,
    );
  }
  const secrets = new Set(secretNames(manifest));
  const catalog = catalogOf(manifest.resources?.r2);
  if (catalog) {
    const secret = secretEntries(manifest).find(
      (s) => s.name === "BASIN_TOKEN",
    );
    if (catalog.sql || secret) {
      if (
        bindings.has("BASIN_TOKEN") ||
        settingNames(manifest).includes("BASIN_TOKEN") ||
        secret?.generate ||
        secret?.file ||
        secret?.feature
      )
        throw new ManifestError(
          "Invalid everyapp.config: Basin needs BASIN_TOKEN as a dedicated app secret.",
        );
    }
  }
  for (const name of settingNames(manifest)) {
    if (bindings.has(name)) {
      throw new ManifestError(
        `Invalid everyapp.config: settings: ${name} is one of the app's bindings; pick another name for the setting`,
      );
    }
    if (secrets.has(name)) {
      throw new ManifestError(
        `Invalid everyapp.config: settings: ${name} is one of the app's secrets too; declare it once, under secrets when it is a key, under settings when it isn't`,
      );
    }
  }
  if (isReservedAppId(manifest.id)) {
    throw new ManifestError(
      `Invalid everyapp.config: id "${manifest.id}" is reserved for the platform.`,
    );
  }
  assertPreviousIds(manifest);
  assertOtherApps(manifest);

  for (const route of manifest.public ?? []) {
    assertPublicPathIsSafe(route.path);
    // /mcp stays private on an app host: the Gateway's own /mcp is the
    // one MCP connector, and Access never lets an app's /mcp through. A
    // pattern that covers /mcp (`/:page`) under any of the route's
    // methods is the same hole as the path itself.
    const named = route.path === "/mcp" || route.path.startsWith("/mcp/");
    const covers =
      named ||
      (route.methods ?? ["GET"]).some(
        (method) => matchPublicRoute([route], method, "/mcp").public,
      );
    if (covers) {
      throw new ManifestError(
        `Invalid everyapp.config: public: ${route.path} can't be public${named ? "" : " (it covers /mcp)"}; /mcp stays private on an app host, and the Gateway's own /mcp serves the app's tools`,
      );
    }
    // A public route over the TanStack server-function endpoint makes every
    // server function that skips its own user check callable by anyone: the
    // same-origin guard there is a CSRF check, not authentication. A public
    // page that needs data gets its own route (`/api/public/...`).
    const coversServerFns = ["GET", "POST"].some(
      (method) => matchPublicRoute([route], method, "/_serverFn/fn").public,
    );
    if (coversServerFns) {
      throw new ManifestError(
        `Invalid everyapp.config: public: ${route.path} can't be public (it covers /_serverFn, where every server function lives); serve the public page's data from a route of its own, such as /api/public/...`,
      );
    }
  }
  for (const path of manifest.publicAssets ?? []) {
    assertPublicPathIsSafe(path, PUBLIC_ASSET_LABEL);
  }
  assertPublicAssetsSkipMcp(manifest);
  assertBearerRoutesAreSafe(manifest);
  assertHelperWorkersAreDeclared(manifest);
  assertQueuesAreConsistent(manifest);
  assertDatabaseIsConsistent(manifest);
  assertPipelinesAreConsistent(manifest);
  assertAiGatewayIdsFit(manifest);
  assertFeaturesAreConsistent(manifest, options.capabilities);
  return manifest;
}

/**
 * Each AI Gateway's id fits Cloudflare's 64 characters on any Gateway:
 * the Worker name it starts with is `every-<orgKey>-<id>`, and an org key
 * is at most {@link MAX_ORG_KEY_LENGTH} characters, so the longest id the
 * manifest can give is known before any organization is.
 */
function assertAiGatewayIdsFit(manifest: EveryAppManifest): void {
  const longestWorker = registryWorkerNameFor({
    appId: manifest.id,
    orgKey: "k".repeat(MAX_ORG_KEY_LENGTH),
  });
  for (const { name } of manifest.resources?.aiGateway ?? []) {
    const id = aiGatewayIdFor(longestWorker, name);
    if (id.length > MAX_AI_GATEWAY_ID_LENGTH) {
      throw new ManifestError(
        `Invalid everyapp.config: resources.aiGateway: ${name} would make an AI Gateway id of up to ${id.length} characters (${aiGatewayIdFor(registryWorkerNameFor({ appId: manifest.id, orgKey: "<orgKey>" }), name)}), longer than Cloudflare's ${MAX_AI_GATEWAY_ID_LENGTH}; shorten the binding name.`,
      );
    }
  }
}

/**
 * The features read against the rest of the manifest: each lists
 * something to set, every capability or provider it names is declared
 * (under `capabilities` or `providers`) and in no other feature, and each
 * secret or setting name is declared in one place only (the top level or
 * one feature), under the same name rules as the top level's.
 */
function assertFeaturesAreConsistent(
  manifest: EveryAppManifest,
  lookup?: CapabilityLookup,
): void {
  const fail = (path: string, message: string): never => {
    throw new ManifestError(`Invalid everyapp.config: ${path}: ${message}`);
  };
  const where = new Map<string, string>();
  for (const entry of manifest.secrets ?? []) {
    where.set(typeof entry === "string" ? entry : entry.name, "secrets");
  }
  for (const entry of manifest.settings ?? []) {
    if (!where.has(entry.name)) where.set(entry.name, "settings");
  }
  const capabilities = new Set(Object.keys(manifest.capabilities ?? {}));
  const providers = new Set(providerIds(manifest));
  const listedBy = new Map<string, string>();
  for (const [id, feature] of Object.entries(manifest.features ?? {})) {
    const path = `features.${id}`;
    const names = [
      ...(feature.secrets ?? []).map((entry) => ({
        name: typeof entry === "string" ? entry : entry.name,
        field: "secrets",
        what: "secret" as const,
      })),
      ...(feature.settings ?? []).map((entry) => ({
        name: entry.name,
        field: "settings",
        what: "setting" as const,
      })),
    ];
    if (
      names.length === 0 &&
      !feature.capabilities?.length &&
      !feature.providers?.length
    ) {
      fail(
        path,
        "lists nothing to set; give it secrets, settings, capabilities or providers, or drop it",
      );
    }
    for (const { name, field, what } of names) {
      const at = `${path}.${field}`;
      const before = where.get(name);
      if (before) {
        fail(
          at,
          `${name} is declared under ${before} too; a name goes in one place: the top level or one feature`,
        );
      }
      where.set(name, at);
      const refused = ownNameRefusal(name, what, lookup);
      if (refused) fail(at, refused);
    }
    for (const [field, declared, top] of [
      ["capabilities", capabilities, "capabilities"],
      ["providers", providers, "providers"],
    ] as const) {
      for (const each of feature[field] ?? []) {
        if (!declared.has(each)) {
          fail(
            `${path}.${field}`,
            `${each} isn't declared under ${top}; declare it there too`,
          );
        }
        const key = `${field}:${each}`;
        const other = listedBy.get(key);
        if (other) {
          fail(
            `${path}.${field}`,
            `${each} is in features.${other} too; a ${field === "capabilities" ? "capability" : "provider"} belongs to one feature`,
          );
        }
        listedBy.set(key, id);
      }
    }
  }
}

/**
 * Each helper Worker is named once, and every Durable Object or Workflow
 * that names a helper Worker names a declared one.
 */
function assertHelperWorkersAreDeclared(manifest: EveryAppManifest): void {
  const helpers = new Set<string>();
  for (const { name } of manifest.workers ?? []) {
    if (helpers.has(name)) {
      throw new ManifestError(
        `Invalid everyapp.config: workers lists "${name}" twice.`,
      );
    }
    helpers.add(name);
  }
  const resources = manifest.resources;
  for (const resource of [
    ...(resources?.durableObjects ?? []),
    ...(resources?.workflows ?? []),
  ]) {
    if (resource.worker !== undefined && !helpers.has(resource.worker)) {
      throw new ManifestError(
        `Invalid everyapp.config: ${resource.name} is defined by Worker "${resource.worker}", which workers doesn't declare.`,
      );
    }
  }
  for (const resource of resources?.hyperdrive ?? []) {
    if (resource.worker !== undefined && !helpers.has(resource.worker)) {
      throw new ManifestError(
        `Invalid everyapp.config: Hyperdrive ${resource.name} is bound by Worker "${resource.worker}", which workers doesn't declare.`,
      );
    }
  }
}

/**
 * Each queue's consumer is a Worker the app has, and its dead-letter
 * queue another of the app's queues: Cloudflare creates a dead-letter
 * queue that doesn't exist, so naming anything else would make a queue
 * no deploy records.
 */
function assertQueuesAreConsistent(manifest: EveryAppManifest): void {
  const queues = manifest.resources?.queues ?? [];
  const helpers = new Set((manifest.workers ?? []).map(({ name }) => name));
  const bindings = new Set(queues.map(({ name }) => name));
  for (const queue of queues) {
    if (queue.consumer === undefined || queue.consumer === true) continue;
    const { worker, deadLetterQueue } = queue.consumer;
    if (worker !== undefined && !helpers.has(worker)) {
      throw new ManifestError(
        `Invalid everyapp.config: Queue ${queue.name} is consumed by Worker "${worker}", which workers doesn't declare.`,
      );
    }
    if (deadLetterQueue === undefined) continue;
    if (deadLetterQueue === queue.name) {
      throw new ManifestError(
        `Invalid everyapp.config: Queue ${queue.name} can't be its own dead-letter queue; name another of resources.queues.`,
      );
    }
    if (!bindings.has(deadLetterQueue)) {
      throw new ManifestError(
        `Invalid everyapp.config: Queue ${queue.name}'s deadLetterQueue "${deadLetterQueue}" isn't one of resources.queues; declare it there and name its binding.`,
      );
    }
  }
}

function assertPipelinesAreConsistent(manifest: EveryAppManifest): void {
  const pipelines = manifest.resources?.pipelines ?? [];
  if (pipelines.length === 0) return;
  const catalog = catalogOf(manifest.resources?.r2);
  const tables = new Map<string, string>();
  const derived = new Map<string, string>();
  for (const pipeline of pipelines) {
    for (const name of Object.values(pipelineNamesFor("", pipeline.name))) {
      const other = derived.get(name);
      if (other) {
        throw new ManifestError(
          `Invalid everyapp.config: Pipelines ${other} and ${pipeline.name} would get the same Cloudflare name ${name.slice(2)}; rename one.`,
        );
      }
      derived.set(name, pipeline.name);
    }
    if (pipeline.bucket !== catalog?.name) {
      throw new ManifestError(
        `Invalid everyapp.config: Pipeline ${pipeline.name} writes to bucket ${pipeline.bucket}, which isn't the r2 entry with a catalog; declare it as { name: "${pipeline.bucket}", catalog: {} } in resources.r2.`,
      );
    }
    const columns = new Set<string>();
    for (const { name } of pipeline.schema) {
      if (columns.has(name)) {
        throw new ManifestError(
          `Invalid everyapp.config: Pipeline ${pipeline.name}'s schema has the column ${name} twice; give each column its own name.`,
        );
      }
      columns.add(name);
    }
    const table = `${pipeline.namespace}.${pipeline.table}`;
    const other = tables.get(table);
    if (other) {
      throw new ManifestError(
        `Invalid everyapp.config: Pipelines ${other} and ${pipeline.name} both write to the table ${table}; give each its own table.`,
      );
    }
    tables.set(table, pipeline.name);
  }
}

/**
 * Postgres migrations and the database the code talks to agree, and each
 * binding name is used once among the app's storage bindings.
 */
function assertDatabaseIsConsistent(manifest: EveryAppManifest): void {
  if (
    manifest.migrations?.dialect === "postgresql" &&
    manifest.database?.provider !== "postgres"
  ) {
    throw new ManifestError(
      'Invalid everyapp.config: Postgres migrations (migrations.dialect "postgresql") need database: { provider: "postgres" }.',
    );
  }
  const names = new Set<string>();
  for (const name of [
    ...(manifest.resources?.d1 ?? []),
    ...(manifest.resources?.kv ?? []),
    ...r2BindingsOf(manifest.resources?.r2),
    ...(manifest.resources?.r2 ?? []).flatMap((entry) =>
      typeof entry === "string" ? [] : [catalogBindingFor(entry.name)],
    ),
    ...(manifest.resources?.hyperdrive ?? []).map((h) => h.name),
    ...(manifest.resources?.queues ?? []).map((q) => q.name),
    ...(manifest.resources?.ai ?? []),
    ...(manifest.resources?.browser ?? []),
    ...(manifest.resources?.images ?? []),
    ...(manifest.resources?.vectorize ?? []).map((v) => v.name),
    ...(manifest.resources?.aiGateway ?? []).map((g) => g.name),
    ...(manifest.resources?.sendEmail ?? []).map((s) => s.name),
    ...(manifest.resources?.secretsStore ?? []).map((s) => s.name),
    ...(manifest.resources?.analyticsEngine ?? []).map((a) => a.name),
    ...(manifest.resources?.artifacts ?? []).map((a) => a.name),
    ...(manifest.resources?.pipelines ?? []).map((p) => p.name),
  ]) {
    if (names.has(name)) {
      throw new ManifestError(
        `Invalid everyapp.config: the binding ${name} is declared twice in resources.`,
      );
    }
    names.add(name);
  }
}

/**
 * The names the app's Workers read their bindings from `env` by: the
 * manifest's resources, helper Worker bindings, DATABASE_PROVIDER when a
 * database is named, and ASSETS. A secret can't take one of them.
 */
export function bindingNamesOf(
  manifest: Pick<Manifest, "resources" | "workers" | "database">,
): Set<string> {
  return new Set([
    ...(manifest.resources?.d1 ?? []),
    ...(manifest.resources?.kv ?? []),
    ...r2BindingsOf(manifest.resources?.r2),
    ...(manifest.resources?.r2 ?? []).flatMap((entry) =>
      typeof entry === "string" ? [] : [catalogBindingFor(entry.name)],
    ),
    ...(manifest.resources?.durableObjects ?? []).map((d) => d.name),
    ...(manifest.resources?.workflows ?? []).map((w) => w.name),
    ...(manifest.resources?.hyperdrive ?? []).map((h) => h.name),
    ...(manifest.resources?.queues ?? []).map((q) => q.name),
    ...(manifest.resources?.ai ?? []),
    ...(manifest.resources?.browser ?? []),
    ...(manifest.resources?.images ?? []),
    ...(manifest.resources?.vectorize ?? []).map((v) => v.name),
    ...(manifest.resources?.aiGateway ?? []).map((g) => g.name),
    ...(manifest.resources?.sendEmail ?? []).map((s) => s.name),
    ...(manifest.resources?.secretsStore ?? []).map((s) => s.name),
    ...(manifest.resources?.analyticsEngine ?? []).map((a) => a.name),
    ...(manifest.resources?.artifacts ?? []).map((a) => a.name),
    ...(manifest.resources?.pipelines ?? []).map((p) => p.name),
    ...(manifest.workers ?? []).flatMap((w) => (w.binding ? [w.binding] : [])),
    ...(manifest.database ? ["DATABASE_PROVIDER"] : []),
    "ASSETS",
  ]);
}

/**
 * What a manifest asks for that an app on `tier` can't have, as sentences.
 * The dispatch tier (customer code in a Workers for Platforms namespace)
 * gets no Hyperdrive: an account holds at most 25 configs, so they are kept
 * for first-party apps. Nor R2 buckets yet: the hosted deployer refuses R2
 * bindings. Nor Workers AI: the binding bills whatever account the Worker
 * runs in, the platform's here, with no Gateway budget (the `workers-ai`
 * provider is the brokered path). Nor Browser Rendering: the browser time
 * bills the platform's account the same way, nor Images, whose
 * transformations do too. Nor Vectorize indexes: the hosted deployer makes
 * none. Nor AI Gateways yet. Nor a `send_email` binding: it would send from
 * the platform's account, past the Gateway's budgets and sender list. Nor
 * Secrets Store secrets: the store is the platform account's. Nor Analytics
 * Engine: a dataset's name is account-wide, and its writes bill the account.
 * Nor Artifacts yet: its repos would live in, and bill, the platform's account.
 * Nor inbound mail: the platform's zones aren't an organization's to route.
 * Nor secrets or settings of its own: a third-party Worker gets GATEWAY_URL and
 * EVERY_APP_ORG_ID only, and nothing sets another.
 */
export function manifestTierProblems(
  manifest: Pick<
    Manifest,
    "resources" | "email" | "secrets" | "settings" | "apps"
  >,
  tier: string,
): string[] {
  if (tier === "service_binding") return [];
  if (tier !== "dispatch") return [`apps on tier "${tier}" can't be deployed`];
  const problems: string[] = [];
  if (Object.keys(manifest.apps ?? {}).length)
    problems.push(DISPATCH_APP_TOOLS_PROBLEM);
  if (manifest.resources?.hyperdrive?.length) {
    problems.push(
      "resources.hyperdrive: Hyperdrive isn't available to apps in a dispatch namespace (an account holds at most 25 configs)",
    );
  }
  if (manifest.resources?.r2?.length) {
    problems.push(
      "resources.r2: R2 buckets aren't available to apps in a dispatch namespace yet",
    );
  }
  if (manifest.resources?.queues?.length) {
    problems.push(
      "resources.queues: Queues aren't available to apps in a dispatch namespace yet",
    );
  }
  if (manifest.resources?.ai?.length) {
    problems.push(
      "resources.ai: the Workers AI binding isn't available to apps in a dispatch namespace (it bills the platform's account); list the workers-ai provider instead",
    );
  }
  if (manifest.resources?.browser?.length) {
    problems.push(
      "resources.browser: Browser Rendering isn't available to apps in a dispatch namespace (it bills the platform's account)",
    );
  }
  if (manifest.resources?.images?.length) {
    problems.push(
      "resources.images: the Images binding isn't available to apps in a dispatch namespace (it bills the platform's account)",
    );
  }
  if (manifest.resources?.vectorize?.length) {
    problems.push(
      "resources.vectorize: Vectorize indexes aren't available to apps in a dispatch namespace yet",
    );
  }
  if (manifest.resources?.aiGateway?.length) {
    problems.push(
      "resources.aiGateway: AI Gateways aren't available to apps in a dispatch namespace yet",
    );
  }
  if (manifest.resources?.sendEmail?.length) {
    problems.push(
      "resources.sendEmail: Email sending bindings aren't available to apps in a dispatch namespace (they send through the Gateway's email capability)",
    );
  }
  if (manifest.resources?.secretsStore?.length) {
    problems.push(
      "resources.secretsStore: Secrets Store secrets aren't available to apps in a dispatch namespace (the store is the platform account's)",
    );
  }
  if (manifest.resources?.analyticsEngine?.length) {
    problems.push(
      "resources.analyticsEngine: Analytics Engine datasets aren't available to apps in a dispatch namespace (their names are account-wide and their writes bill the platform's account)",
    );
  }
  if (manifest.resources?.pipelines?.length) {
    problems.push(
      "resources.pipelines: Pipelines aren't available to apps in a dispatch namespace (an account holds at most 20, and they write to the account's buckets)",
    );
  }
  if (manifest.resources?.artifacts?.length) {
    problems.push(
      "resources.artifacts: Artifacts isn't available to apps in a dispatch namespace yet (its repos would live in, and bill, the platform's account)",
    );
  }
  if (manifest.email?.inbound === true) problems.push(DISPATCH_INBOUND_PROBLEM);
  if (manifest.secrets?.length) {
    problems.push(
      "secrets: third-party apps can't have secrets of their own yet",
    );
  }
  if (manifest.settings?.length) {
    problems.push(
      "settings: third-party apps can't have settings of their own yet",
    );
  }
  return problems;
}

/**
 * The dev Worker name, and the name apps registered before org-scoped names
 * keep, e.g. "todo" -> "every-todo".
 */
export function workerNameFor(appId: string): string {
  return appId.startsWith("every-") ? appId : `every-${appId}`;
}

/**
 * The default Gateway's Worker script name (`gatewayNames(null).worker`);
 * a named Gateway's is `every-app-gateway-<name>` (./gatewayNames.ts). No
 * app may use or bind either.
 */
export const GATEWAY_WORKER_NAME = GATEWAY_ROOT;

/** Cloudflare's limit on a Worker's name. */
export const MAX_WORKER_NAME_LENGTH = 63;

/**
 * Names the gateway's own resources use: its Worker, D1 database and KV
 * namespace (`every-app-gateway`, `every-app-gateway-OAUTH_KV`). No app
 * Worker may take one, and so no app
 * resource either, since a get-or-create by name would hand the app the
 * gateway's own.
 */
export function isReservedName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === GATEWAY_WORKER_NAME || lower.startsWith(`${GATEWAY_WORKER_NAME}-`)
  );
}

/**
 * What separates an org-scoped app's Worker name from the suffix of a
 * resource named after it. Org keys have no hyphens and no org-scoped app id
 * may contain it, so `every-acme-notes--archive` can only ever be app
 * `notes`'s ARCHIVE database, never app `notes-archive`'s own.
 */
export { RESOURCE_SEPARATOR } from "./gatewayNames";

interface RegistryNaming {
  appId: string;
  /** The organization's immutable key (`organization_keys.org_key`). */
  orgKey: string | null;
  /**
   * The Gateway's name (./gatewayNames.ts): null or absent for the default
   * Gateway. A named Gateway's apps are `every-<name>--<orgKey>-<appId>`.
   */
  gatewayName?: string | null;
}

/**
 * The Worker name the gateway assigns an app at registration,
 * `every-<orgKey>-<appId>` (on a named Gateway, behind its app prefix:
 * `every-<name>--<orgKey>-<appId>`), so two organizations never share a
 * Worker, D1 database or KV namespace, and two Gateways in one account
 * never do either.
 */
export function registryWorkerNameFor({
  appId,
  orgKey,
  gatewayName,
}: RegistryNaming): string {
  if (!orgKey) throw new Error("An org-scoped Worker name needs an org key.");
  return `${gatewayNames(gatewayName).appPrefix}${orgKey}-${appId}`;
}

/**
 * Whether a registry row's Worker is the one its naming rule gives it, fits
 * Cloudflare's limit and isn't the gateway's. The gateway only binds such
 * rows, so the registry can never route a hostname to another Worker in the
 * Cloudflare account.
 */
export function isRegistryWorkerName(
  row: RegistryNaming & {
    workerName: string;
    /**
     * The ids the app was registered under before a rename (the registry's
     * `app_previous_ids`): a renamed app keeps the Worker its first id
     * named, so the Worker may be the one any of them gives it.
     */
    previousAppIds?: readonly string[];
  },
): boolean {
  if (
    isReservedName(row.workerName) ||
    row.workerName.length > MAX_WORKER_NAME_LENGTH ||
    !row.orgKey
  ) {
    return false;
  }
  const appIds = [row.appId, ...(row.previousAppIds ?? [])];
  if (appIds.some((appId) => appId.includes(RESOURCE_SEPARATOR))) return false;
  return appIds.some(
    (appId) => row.workerName === registryWorkerNameFor({ ...row, appId }),
  );
}

/**
 * The D1 database or KV namespace an app Worker's binding uses: `DB` and
 * `KV` take the Worker's name, any other binding appends its own after
 * {@link RESOURCE_SEPARATOR} (`every-acme-notes--archive`).
 */
export function resourceNameFor(workerName: string, binding: string): string {
  if (binding === "DB" || binding === "KV") return workerName;
  return suffixedName(workerName, binding);
}

/** Cloudflare's limit on an R2 bucket's name. */
export const MAX_BUCKET_NAME_LENGTH = 63;

/**
 * The R2 bucket an app Worker's binding uses: `R2` takes the Worker's name
 * (the bucket apps bound by hand before `resources.r2`), any other binding
 * appends its own after {@link RESOURCE_SEPARATOR}
 * (`every-acme-postiz--media`).
 */
export function bucketNameFor(workerName: string, binding: string): string {
  return binding === "R2" ? workerName : suffixedName(workerName, binding);
}

/** Cloudflare's limit on a queue's name. */
export const MAX_QUEUE_NAME_LENGTH = 63;

/**
 * Cloudflare's rule for a queue's name: lowercase letters, digits and
 * hyphens, starting and ending with a letter or digit, at most
 * {@link MAX_QUEUE_NAME_LENGTH} characters.
 */
const QUEUE_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The queue an app Worker's binding produces to and consumes from, named
 * after the Worker: `every-acme-seo` and `JOBS` → `every-acme-seo--jobs`.
 * Queue names are unique in the account, and new app ids can't contain
 * `--`, so one app's queue is never named like another app's.
 */
export function queueNameFor(workerName: string, binding: string): string {
  return suffixedName(workerName, binding);
}

/** Whether Cloudflare takes `name` for a queue ({@link MAX_QUEUE_NAME_LENGTH}). */
export function isValidQueueName(name: string): boolean {
  return name.length <= MAX_QUEUE_NAME_LENGTH && QUEUE_NAME.test(name);
}

/** Cloudflare's limit on a Vectorize index's name. */
export const MAX_VECTORIZE_NAME_LENGTH = 64;

/**
 * The Vectorize index an app Worker's binding uses: always
 * `<worker>--<binding>` (`every-acme-notes--vectors`), the binding
 * lowercased with `_` as `-`, so lowercase letters, digits and hyphens,
 * which is what Cloudflare accepts. At most
 * {@link MAX_VECTORIZE_NAME_LENGTH} characters, which the deploy checks
 * once the Worker's name is known (`VECTORIZE_NAME_TOO_LONG`).
 */
export function vectorizeNameFor(workerName: string, binding: string): string {
  return suffixedName(workerName, binding);
}

/** Cloudflare's limit on an AI Gateway's id. */
export const MAX_AI_GATEWAY_ID_LENGTH = 64;

/** The longest organization key registration assigns (`orgKeyCandidates()`). */
export const MAX_ORG_KEY_LENGTH = 12;

/**
 * Cloudflare's rule for an AI Gateway's id, seen live on 2026-10-24
 * (`[7001] not valid ID format` otherwise): lowercase letters and digits,
 * joined by single hyphens, at most {@link MAX_AI_GATEWAY_ID_LENGTH}.
 */
const AI_GATEWAY_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isAiGatewayId(id: string): boolean {
  return id.length <= MAX_AI_GATEWAY_ID_LENGTH && AI_GATEWAY_ID.test(id);
}

/**
 * The AI Gateway an app Worker's binding uses: the Worker's name and the
 * binding lowercased with `_` as `-`, joined by ONE hyphen
 * (`every-acme-notes` and `AI_GATEWAY` → `every-acme-notes-ai-gateway`),
 * since an id may not hold {@link RESOURCE_SEPARATOR}. So the id alone
 * doesn't say whose it is (app `notes-ai`'s `GATEWAY` would be the same);
 * the resource ledger does, and refuses one it didn't record.
 */
export function aiGatewayIdFor(workerName: string, binding: string): string {
  return `${aiGatewayWorkerStem(workerName)}-${binding.toLowerCase().replaceAll("_", "-")}`;
}

/**
 * What an app's AI Gateway ids start with: its Worker name, except on a
 * named Gateway, whose app Workers hold `--` (`every-demo--acme-notes`),
 * which an id may not: those go under the Gateway's reserved root instead
 * (`every-app-gateway-demo-acme-notes`), which keeps them apart from every
 * other Gateway's (./gatewayNames.ts).
 */
function aiGatewayWorkerStem(workerName: string): string {
  const named = /^every-([a-z0-9]+)--(.+)$/.exec(workerName);
  if (!named) return workerName;
  return `${gatewayNames(named[1]).aiGatewayPrefix}${named[2]}`;
}

/**
 * The Secrets Store secret an app Worker's binding uses, in the account's
 * store: `<worker>--<binding lowercased, _ as ->` for every binding
 * (`every-acme-shop--stripe-key`), so the teardown's `every-` scan finds it.
 */
export function storeSecretNameFor(
  workerName: string,
  binding: string,
): string {
  return suffixedName(workerName, binding);
}

/**
 * The Analytics Engine dataset an app Worker's binding writes to when the
 * manifest names none: the binding after {@link RESOURCE_SEPARATOR}, as
 * every other account-wide name (`every-acme-shop--events`). SQL reads it
 * double-quoted (`FROM "every-acme-shop--events"`): the API's parser takes
 * an unquoted `-` as minus.
 */
export function analyticsDatasetFor(
  workerName: string,
  binding: string,
): string {
  return suffixedName(workerName, binding);
}

/** Cloudflare's limit on an Artifacts namespace's name. */
export const MAX_ARTIFACTS_NAMESPACE_LENGTH = 63;

/** Cloudflare's rule for an Artifacts namespace's name (its upload API's pattern). */
const ARTIFACTS_NAMESPACE = /^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9._])?$/;

/**
 * The Artifacts namespace an app Worker's binding uses: the binding after
 * {@link RESOURCE_SEPARATOR}, as every other account-wide name
 * (`every-acme-birds--memory`). A namespace is an account-wide name, so
 * the policy refuses any other.
 */
export function artifactsNamespaceFor(
  workerName: string,
  binding: string,
): string {
  return suffixedName(workerName, binding);
}

/** Whether Cloudflare takes `namespace` as an Artifacts namespace's name. */
export function isArtifactsNamespace(namespace: string): boolean {
  return (
    namespace.length >= 2 &&
    namespace.length <= MAX_ARTIFACTS_NAMESPACE_LENGTH &&
    ARTIFACTS_NAMESPACE.test(namespace)
  );
}

function suffixedName(workerName: string, binding: string): string {
  const suffix = binding.toLowerCase().replaceAll("_", "-");
  return `${workerName}${RESOURCE_SEPARATOR}${suffix}`;
}

/**
 * Reject public-route declarations that are structurally dangerous, regardless
 * of request-time normalization. These are author mistakes, so they fail the
 * deploy rather than silently narrowing.
 */
export function assertPublicPathIsSafe(
  path: string,
  what = "Public route",
): void {
  if (!path.startsWith("/")) {
    throw new ManifestError(
      `${what} path must be absolute (start with "/"): ${JSON.stringify(path)}`,
    );
  }
  // A root catch-all defeats default-private. Hard error, never a warning.
  if (path === "/*" || path === "/**" || path === "*" || path === "/") {
    throw new ManifestError(
      `${what} "${path}" exposes the entire app. A catch-all public route is not allowed.`,
    );
  }
  if (path.includes("%")) {
    throw new ManifestError(
      `${what} "${path}" must not contain percent-encoding; declare the decoded path.`,
    );
  }
  if (path.includes("\\")) {
    throw new ManifestError(`${what} "${path}" must not contain backslashes.`);
  }
  const segments = path.split("/");
  if (segments.some((s) => s === "." || s === "..")) {
    throw new ManifestError(
      `${what} "${path}" must not contain "." or ".." segments.`,
    );
  }
  for (const segment of segments) {
    if (segment.startsWith(":") && !/^:[A-Za-z_][A-Za-z0-9_]*$/.test(segment)) {
      throw new ManifestError(
        `${what} "${path}" has an invalid named segment "${segment}".`,
      );
    }
  }
  // Nothing under the reserved internal namespace can be public.
  const firstSegment = "/" + (segments[1] ?? "");
  if (
    path === EVERYAPP_INTERNAL_PREFIX ||
    path.startsWith(EVERYAPP_INTERNAL_PREFIX + "/") ||
    firstSegment === EVERYAPP_INTERNAL_PREFIX
  ) {
    throw new ManifestError(
      `${what} "${path}" targets the reserved ${EVERYAPP_INTERNAL_PREFIX} namespace, which can never be public.`,
    );
  }
}

function isSafeRelativePath(value: string): boolean {
  if (!value.trim()) return false;
  if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) return false;
  return !value.split(/[\\/]+/).some((segment) => segment === "..");
}
