import { relations, sql } from "drizzle-orm";
import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
  foreignKey,
  primaryKey,
} from "drizzle-orm/sqlite-core";
import { members, organizations, users } from "./auth.schema";

/**
 * Organization app catalog - managed per organization. The CLI writes the
 * registry columns straight into D1 in self-host (ADR-0003), with the
 * rules in `@every-app/perimeter/registry`.
 */
export const apps = sqliteTable(
  "apps",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    appSlug: text("app_slug").notNull(), // e.g., "crm"
    name: text("name").notNull(),
    description: text("description").notNull(),
    // --- perimeter routing + policy registry columns ---
    // Full routing hostname, e.g. "todo-acme.example.com" (unique per gateway).
    hostname: text("hostname").unique(),
    // Service-binding / script name assigned at registration,
    // "every-<orgKey>-<appId>". Unique per gateway: worker names share one
    // Cloudflare-account namespace, and D1/KV resource names derive from
    // them.
    workerName: text("worker_name").unique(),
    // 'service_binding' now; 'dispatch' reserved for third-party apps on
    // the hosted gateway. Any other value is unroutable (a 503), never
    // coerced (packages/perimeter/src/registry/apps.ts).
    tier: text("tier").notNull().default("service_binding"),
    // 'org': the organization's own app. 'shared': a first-party app the
    // platform organization owns, for members of every organization (the
    // hosted gateway). Parsed like `tier`.
    scope: text("scope").notNull().default("org"),
    // JSON snapshot of everyapp.config.ts, taken when a deploy uploads the
    // app's Worker, so a new route policy goes live with the new code.
    manifest: text("manifest"),
    // The installation's email configuration (`everyapp email set`), never
    // the manifest's: a release bakes the manifest in, and whoever installs
    // it must not inherit the first deployer's domain. JSON string[] of the
    // `from` patterns the gateway lets the app send as, and of the addresses
    // the CLI routes to its Worker with Email Routing. Null: none set.
    emailSenders: text("email_senders"),
    emailInbound: text("email_inbound"),
    // JSON string[] of the secrets on the app's own Worker, as the CLI
    // last recorded them (deploy, register, secret set|unset, status),
    // everyapp's own left out. The settings model reads it to say whether
    // a required secret of the app's own is set; null (never recorded)
    // counts as unknown and never blocks.
    secretNames: text("secret_names"),
    // Whether the app had every required setting the last time its
    // readiness was evaluated (server/app-setup.ts; the CLI after
    // configure, secret set|unset and deploy): "ready" | "needs_setup",
    // or null when never evaluated. The event bus emits app.ready and
    // app.needs_setup on a transition (docs/design/2026-10-events-out.md).
    setupState: text("setup_state"),
    // The app's deploy state:
    //  - 'pending': registered, its Worker not uploaded yet (not bound);
    //  - 'binding': uploaded; the first request that reaches it over the
    //    gateway's service binding makes it 'active';
    //  - 'active' | 'disabled' (bound, 503 while disabled);
    //  - 'deleted': a tombstone, unrouted and hidden, but its slug, hostname
    //    and worker name stay reserved to its organization.
    status: text("status").notNull().default("active"),
    // The Worker version and time of the last upload, and who uploaded it:
    // the Cloudflare login's email, or `api-token:<account id>` in CI.
    versionId: text("version_id"),
    deployedAt: integer("deployed_at", { mode: "timestamp_ms" }),
    deployedByActor: text("deployed_by_actor"),
    // The published release that upload came from (`InstalledRelease` in
    // @every-app/perimeter/registry): its repository, tag and release.json
    // sha256, each null when unknown, all null after a deploy from a
    // checkout. True only while release_version_id equals version_id: a CLI
    // from before these columns records its upload without clearing them.
    releaseRepoUrl: text("release_repo_url"),
    releaseTag: text("release_tag"),
    releaseSha256: text("release_sha256"),
    releaseVersionId: text("release_version_id"),
    // "Available to everyone": every member of the organization opens it.
    // Who opens an app is computed (server/repositories/effective-access.ts):
    // this flag, or an owner or admin role, or a person's grant
    // (`user_app_access`), or a group's (`group_app_access`).
    everyone: integer("everyone", { mode: "boolean" }).default(false).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("apps_id_organization_unique").on(
      table.id,
      table.organizationId,
    ),
    uniqueIndex("apps_organization_app_slug_unique").on(
      table.organizationId,
      table.appSlug,
    ),
    index("apps_organization_id_idx").on(table.organizationId),
  ],
);

/**
 * A person's grant to one app: someone who isn't an owner or admin opens an
 * app that isn't available to everyone with one of these, or through a
 * group (groups.schema.ts).
 */
export const userAppAccess = sqliteTable(
  "user_app_access",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    appRowId: text("app_row_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    grantedAt: integer("granted_at", { mode: "timestamp_ms" })
      .default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
      .notNull(),
    grantedBy: text("granted_by").references(() => users.id, {
      onDelete: "set null",
    }), // Which owner granted access (null for system/migration)
  },
  (table) => [
    foreignKey({
      columns: [table.appRowId, table.organizationId],
      foreignColumns: [apps.id, apps.organizationId],
      name: "user_app_access_app_row_org_fk",
    }).onDelete("cascade"),
    uniqueIndex("user_app_access_user_app_unique").on(
      table.organizationId,
      table.userId,
      table.appRowId,
    ),
    index("user_app_access_organization_id_idx").on(table.organizationId),
    index("user_app_access_user_id_idx").on(table.userId),
    index("user_app_access_app_row_id_idx").on(table.appRowId),
  ],
);

/**
 * An id (and its hostname) an app had before it was renamed
 * (docs/design/2026-11-app-rename.md; the rules are `planRename` in
 * @every-app/perimeter/registry, the CLI's deploy writes them). The app's
 * row keeps its primary key, so everything keyed by `app_row_id` stays with
 * it; its Worker keeps the name the first id gave it, which is why the id
 * stays this app's for good (one row per organization and id). The
 * hostname is served while `retired_at` is null (page loads redirecting to
 * the app's hostname now once `moved_at` is set); a deploy whose
 * `previousIds` no longer lists the id retires it, one that lists it again
 * serves it again.
 */
export const appPreviousIds = sqliteTable(
  "app_previous_ids",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    // The previous id, e.g. "talk".
    appSlug: text("app_slug").notNull(),
    appRowId: text("app_row_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    // The hostname the app had under that id. Unique across the gateway,
    // like `apps.hostname`, and never handed to another app.
    hostname: text("hostname").notNull().unique(),
    renamedAt: integer("renamed_at", { mode: "timestamp_ms" }).notNull(),
    // When the app's new hostname first answered over HTTPS, after which
    // page loads on this one redirect there. Null until then: the previous
    // hostname serves the app in full, so a rename never sends people to a
    // host still waiting for its certificate.
    movedAt: integer("moved_at", { mode: "timestamp_ms" }),
    retiredAt: integer("retired_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.appSlug] }),
    index("app_previous_ids_app_row_id_idx").on(table.appRowId),
  ],
);

// Personal approval is narrower than opening both apps. A membership or
// installation cannot carry a grant into another organization.
export const appToolGrants = sqliteTable(
  "app_tool_grants",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull(),
    userId: text("user_id").notNull(),
    callerId: text("caller_id").notNull(),
    targetId: text("target_id").notNull(),
    tool: text("tool").notNull(),
    title: text("title").notNull(),
    risk: text("risk", { enum: ["read", "write"] }).notNull(),
    permissionHash: text("permission_hash").notNull(),
    grantedAt: integer("granted_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [
    uniqueIndex("app_tool_grants_scope").on(
      t.organizationId,
      t.userId,
      t.callerId,
      t.targetId,
      t.tool,
    ),
    foreignKey({
      columns: [t.organizationId, t.userId],
      foreignColumns: [members.organizationId, members.userId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.callerId, t.organizationId],
      foreignColumns: [apps.id, apps.organizationId],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.targetId, t.organizationId],
      foreignColumns: [apps.id, apps.organizationId],
    }).onDelete("cascade"),
  ],
);

// Relations
export const appsRelations = relations(apps, ({ many }) => ({
  userAccess: many(userAppAccess),
}));

export const userAppAccessRelations = relations(userAppAccess, ({ one }) => ({
  user: one(users, {
    fields: [userAppAccess.userId],
    references: [users.id],
  }),
  app: one(apps, {
    fields: [userAppAccess.appRowId],
    references: [apps.id],
  }),
  grantedByUser: one(users, {
    fields: [userAppAccess.grantedBy],
    references: [users.id],
  }),
}));
