/**
 * The gateway proxy core — `handleGatewayRequest`.
 *
 * Composes the perimeter: resolve app from Host (activating one whose Worker
 * was just uploaded, through `deps.activate`), refuse to open an app that
 * needs setup (through `deps.needsSetup`), refuse the internal tools
 * contract, guard server functions, refuse a request carrying the session
 * cookie twice (cookie tossing), enforce CSRF (and the WebSocket Origin
 * check), decide public-vs-private, authenticate + authorize (an MCP-only
 * token reaches `/mcp` alone, and only where `everyapp dev` serves it), hand
 * `/mcp` to the local ToolBus under `everyapp dev` (deployed, the Gateway's
 * own `/mcp` is the one connector and `/mcp` on an app host is a private
 * route like any other), strip inbound trust headers, inject a fresh
 * identity JWT (private requests) or the public marker (public routes), or
 * neither (public static files, `publicAssets`), proxy via the
 * `getAppFetcher` seam, stamp security headers, and relay a WebSocket
 * through a lifetime cap (webSocketLifetime.ts). One path it answers
 * itself for someone who may open the app: the launcher's warm-up
 * (`warmApp`).
 *
 * It is dependency-injected end to end so it can be unit-tested in isolation and
 * run for real (D1 registry, Better Auth, service bindings) without changes.
 */
import { parseHost, type ParsedHost } from "./host";
import {
  DUPLICATE_SESSION_COOKIE_MESSAGE,
  hasDuplicateSessionCookie,
  hasSessionCookie,
} from "./cookies";
import {
  UnroutableAppError,
  type AppRegistry,
  type RegisteredApp,
} from "./registry";
import {
  hasFullAppScope,
  mayUseMcp,
  type AuthenticatedSession,
  type SessionAuthenticator,
} from "./session";
import {
  isProtectedResourceMetadataPath,
  isReservedEventsPath,
  isReservedToolsPath,
  isReservedWellKnownPath,
  matchBearerRoute,
  matchPublicAsset,
  matchPublicRoute,
  PROTECTED_RESOURCE_METADATA_PATH,
  WARM_PATH,
} from "./publicRoutes";
import {
  evaluateCsrf,
  evaluateWebSocketOrigin,
  isWebSocketUpgrade,
} from "./csrf";
import { evaluateServerFnRequest, isServerFnPath } from "./serverFunctions";
import { logEvent } from "./log";
import {
  hasBearerCredential,
  hasEveryAppBearer,
  prepareOutboundHeaders,
  stripInboundHeaders,
  withSecurityHeaders,
  IDENTITY_HEADER,
  PUBLIC_HEADER,
} from "./headers";
import {
  IDENTITY_TTL_SECONDS,
  mintIdentityJwt,
  mintPublicMarkerJwt,
} from "@every-app/sdk/internal";
import {
  getAppFetcher,
  AppUnreachableError,
  type AppFetcher,
} from "./getAppFetcher";
import { stripThirdPartyAppHeaders } from "./hostSession";
import { cacheFingerprintedAsset } from "./assetCache";
import { relayWebSocket } from "./webSocketLifetime";
import { appStartingPage, noAppAccessPage, notAPagePage } from "./refusalPage";

/** What {@link GatewayDeps.interceptMcp} receives. */
export interface McpInterceptInput {
  /** The original request; its body is still unread. */
  request: Request;
  app: RegisteredApp;
  /** The authenticated caller, already checked for access to `app`. */
  session: AuthenticatedSession;
}

/** What {@link GatewayDeps.needsConnection} receives. */
export interface NeedsConnectionInput {
  /** The original request, on a private route; its body is still unread. */
  request: Request;
  app: RegisteredApp;
  /** The signed-in caller, already checked for access to `app`. */
  session: AuthenticatedSession;
}

/** What {@link GatewayDeps.needsSetup} receives. */
export interface NeedsSetupInput {
  /** The app, `active` by now. */
  app: RegisteredApp;
  /** The original request, on a private route; its body is still unread. */
  request: Request;
}

/** What {@link GatewayDeps.thirdParty} needs: see hostSession.ts. */
export interface ThirdPartyHostDeps {
  /**
   * Answer an unauthenticated page navigation by starting the per-host
   * session handoff with the control plane (in place of `loginUrl`).
   */
  startSession(request: Request): Promise<Response>;
}

export interface GatewayDeps {
  /** Worker env (carries service bindings + secrets). */
  env: Record<string, unknown>;
  registry: AppRegistry;
  authenticator: SessionAuthenticator;
  /** RS256 private key PEM for minting identity JWTs. */
  privateKeyPem: string;
  /** `iss` claim — the gateway's own URL. */
  issuer: string;
  /** Header kid for minted tokens. Dev sets the dev kid; prod omits (defaults). */
  keyId?: string;
  /**
   * Resolve which app a Host maps to. Production resolves by full hostname; the
   * dev gateway resolves by first label. Injected so neither is hardcoded.
   */
  resolveApp(
    host: ParsedHost,
    registry: AppRegistry,
  ): Promise<RegisteredApp | null>;
  /** Seam override (tests). Defaults to {@link getAppFetcher}. */
  fetcherFor?(env: Record<string, unknown>, app: RegisteredApp): AppFetcher;
  /**
   * The `aud` of every token minted for an app. Defaults to its Worker name,
   * the audience a deployed app expects (EVERYAPP_AUDIENCE), so a token for
   * one organization's copy of an app never opens another's. The dev
   * gateway mints for the app id, which the SDK accepts only under
   * EVERYAPP_DEV.
   */
  audienceFor?(app: RegisteredApp): string;
  /** Optional login URL to 302 to for unauthenticated HTML navigations. */
  loginUrl?: string;
  /**
   * The launcher's URL: the page that tells a signed-in person they can't
   * open an app links to it (their own apps, and Sign out, are there).
   * Unset, the page has no link.
   */
  launcherUrl?: string;
  /**
   * The origin of the OAuth authorization server that issues tokens for
   * app hosts ("Sign in with Every App", docs/design/native-sign-in.md):
   * the gateway's own, when it runs one. Set, every active first-party app
   * host answers RFC 9728 protected-resource metadata at
   * `/.well-known/oauth-protected-resource`, written here from the
   * registry row and never proxied, naming this server alone; and the
   * 401 challenge points a client at it. Unset (OAuth off, a dev gateway
   * without a Gateway, a third-party host), the path stays a 404 like the
   * other discovery documents.
   */
  authorizationServer?: string;
  /**
   * Serve `<app-host>/mcp` from a local ToolBus: `everyapp dev` passes it
   * (the deployed Gateway doesn't; its own `/mcp` is the one connector).
   * Called for the exact path `/mcp` once the caller is authenticated and
   * allowed into the app, unless `/mcp` is a declared public route. Return
   * null, without reading the body, when there is nothing to serve (no
   * tool catalog): the caller gets 503 `mcp_unavailable`, never the app.
   */
  interceptMcp?(input: McpInterceptInput): Promise<Response | null>;
  /**
   * Make a `binding` app live: its Worker is uploaded, and this may be the
   * first request that can reach it. Resolve true once this gateway reaches
   * the Worker over its service binding and has marked the app active; the
   * request is then served as for an active app. False (or a rejection)
   * leaves it "deploying", as does omitting the hook.
   */
  activate?(app: RegisteredApp): Promise<boolean>;
  /**
   * Refuse to open an app that needs setup: a required setting of its
   * manifest (a provider's key, a capability's settings, a secret of the
   * app's own) isn't set yet. Called for every private path once the app
   * is active, before the reserved paths and authentication; a route the
   * manifest declares public is served without asking (a webhook or a
   * badge keeps working while the app waits for its keys, and the app's
   * own code answers for whatever isn't configured). A Response is
   * returned as is: the gateway's answers an HTML GET navigation with a
   * 302 to the launcher's setup dialog, and anything else (API calls, other
   * methods) with a 503 `app_needs_setup`, never naming a setting. Null
   * opens the app; omitting the hook gates nothing.
   */
  needsSetup?(input: NeedsSetupInput): Promise<Response | null>;
  /**
   * Refuse to open an app for this person until they have what it needs of
   * their own: an OAuth provider the app requires, connected and allowed
   * for this app. Called on a private path once the caller is signed in and
   * may open the app (not for `/mcp`), after `needsSetup`. A Response is
   * returned as is: the gateway's sends a page navigation to the
   * launcher's setup dialog, which says what to connect; it lets every
   * other request through, since the app's own calls to the provider are
   * refused anyway. Null opens the app; omitting the hook gates nothing.
   */
  needsConnection?(input: NeedsConnectionInput): Promise<Response | null>;
  /**
   * Set on a third-party host (hostRoutes.ts): sign-in is the per-host
   * session handoff, and app responses lose credentialed CORS and the
   * perimeter's reserved cookies.
   */
  thirdParty?: ThirdPartyHostDeps;
  now?: number;
}

const PUBLIC_MARKER_REUSE_MS = (IDENTITY_TTL_SECONDS * 1000) / 2;

const publicMarkerCache = new Map<
  string,
  { marker: string; mintedAtMs: number }
>();

function json(status: number, body: Record<string, unknown>): Response {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
}

/**
 * A registry row with a tier or scope the gateway doesn't know: the host is
 * an app's, so it is no 404, and it is never routed.
 */
export function unroutableAppResponse(error: UnroutableAppError): Response {
  logEvent(
    "app.unroutable",
    { app: error.appId, message: error.message },
    "error",
  );
  return json(503, { error: "app_unavailable", app: error.appId });
}

/**
 * The origin a native client names as its `resource`: the registry's
 * hostname (what the authorization server declares, never the Host header
 * as sent) under the authorization server's scheme (https, or http on a
 * local Gateway).
 */
function resourceOrigin(
  authorizationServer: string,
  app: RegisteredApp,
): string {
  return `${new URL(authorizationServer).protocol}//${app.hostname}`;
}

/**
 * The 401 challenge of an app host. An app host takes a personal access
 * token, or, where the gateway runs an OAuth server for app hosts
 * (`deps.authorizationServer`), a token issued for exactly this host,
 * found through the protected-resource metadata the challenge names
 * (RFC 9728 §5.1). A client presenting another token is told where to go.
 */
function bearerChallenge(
  deps: GatewayDeps,
  app: RegisteredApp,
  bearerPresented: boolean,
): string {
  const quoted = (value: string) => value.replace(/["\\]/g, "");
  // A third-party (dispatch) host is no OAuth resource: it serves no
  // metadata document, so the challenge names none.
  const nativeResource = deps.authorizationServer && !deps.thirdParty;
  const metadata = nativeResource
    ? `, resource_metadata="${quoted(resourceOrigin(deps.authorizationServer!, app))}${PROTECTED_RESOURCE_METADATA_PATH}"`
    : "";
  if (!bearerPresented) return `Bearer realm="every-app"${metadata}`;
  const gatewayMcp = quoted(`${deps.issuer.replace(/\/$/, "")}/mcp`);
  const hint = nativeResource
    ? `Use a personal access token here, sign in with Every App for this app, or connect ${gatewayMcp}`
    : `Use a personal access token here, or connect ${gatewayMcp}`;
  return `Bearer realm="every-app", error="invalid_token", error_description="${hint}"${metadata}`;
}

function bearerJson(
  status: number,
  body: Record<string, unknown>,
  deps: GatewayDeps,
  app: RegisteredApp,
  bearerPresented: boolean,
): Response {
  return withSecurityHeaders(
    new Response(JSON.stringify(body), {
      status,
      headers: {
        "content-type": "application/json",
        "www-authenticate": bearerChallenge(deps, app, bearerPresented),
      },
    }),
  );
}

/**
 * RFC 9728 protected-resource metadata for an active first-party app host,
 * written from the registry row: the resource is the host's origin, the
 * only authorization server the gateway's. Never the app's to answer, so
 * a public route can't cover it (the reserved-path check runs before any
 * public route is consulted) and nothing here is proxied.
 */
function protectedResourceMetadata(
  authorizationServer: string,
  app: RegisteredApp,
): Response {
  return withSecurityHeaders(
    new Response(
      JSON.stringify({
        resource: resourceOrigin(authorizationServer, app),
        authorization_servers: [authorizationServer],
        resource_name: app.manifest.name ?? app.appId,
        bearer_methods_supported: ["header"],
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
        },
      },
    ),
  );
}

/**
 * A request on a renamed app's previous hostname that moves to its new one
 * (docs/design/2026-11-app-rename.md): a GET or HEAD carrying no bearer
 * and opening no WebSocket, so a page load, a shared link or a bookmark,
 * gets a 308 to the same path and query there. Null for everything else,
 * served on the previous host as on the new: a client follows a redirect
 * across hosts without its Authorization header, and a webhook may not
 * follow one at all. Never cached (`no-store`): renaming the app back
 * must not leave browsers bouncing between the two.
 */
function movedRedirect(
  request: Request,
  url: URL,
  movedTo: string,
): Response | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (hasBearerCredential(request.headers)) return null;
  if (isWebSocketUpgrade(request.headers)) return null;
  return withSecurityHeaders(
    new Response(null, {
      status: 308,
      headers: {
        location: `${url.protocol}//${movedTo}${url.pathname}${url.search}`,
        "cache-control": "no-store",
      },
    }),
  );
}

function wantsHtml(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("text/html");
}

function audienceOf(deps: GatewayDeps, app: RegisteredApp): string {
  return deps.audienceFor ? deps.audienceFor(app) : app.workerName;
}

async function getPublicMarker(
  deps: GatewayDeps,
  app: RegisteredApp,
): Promise<string> {
  const now = deps.now ?? Date.now();
  const audience = audienceOf(deps, app);
  const cacheKey = `${audience}\0${deps.issuer}`;
  const cached = publicMarkerCache.get(cacheKey);
  if (cached && now - cached.mintedAtMs < PUBLIC_MARKER_REUSE_MS) {
    return cached.marker;
  }

  const marker = await mintPublicMarkerJwt(deps.privateKeyPem, {
    audience,
    issuer: deps.issuer,
    keyId: deps.keyId,
    now,
  });
  publicMarkerCache.set(cacheKey, { marker, mintedAtMs: now });
  return marker;
}

/** How a proxied request was let through: see {@link handleGatewayRequest}. */
type ProxyMode = "public" | "user" | "asset";

/**
 * The proxy line: `ms` is the app's time (the fetch over the binding),
 * `gatewayMs` the perimeter's own before it (resolving the app, the
 * session, the access check, the token), so the two can be told apart in
 * Workers Logs. Both are waits, not CPU (see serverTiming).
 */
function logProxy(options: {
  app: RegisteredApp;
  method: string;
  status: number;
  receivedAtMs: number;
  startedAtMs: number;
  mode: ProxyMode;
}): void {
  logEvent("proxy", {
    app: options.app.appId,
    method: options.method,
    status: options.status,
    ms: Date.now() - options.startedAtMs,
    gatewayMs: options.startedAtMs - options.receivedAtMs,
    mode: options.mode,
  });
}

/**
 * The same two durations as a `Server-Timing` header, so a browser's
 * network panel shows how long the perimeter (`gw`) and the app (`app`)
 * each took on every response. Appended, so an app's own entries stay.
 * In Workers the clock advances only at I/O, so both count waits (D1, the
 * binding, a fetch) and not the CPU spent between them: a fresh isolate's
 * initialisation shows as a small `gw` here and as cpuTimeMs in Workers
 * Logs.
 */
function serverTiming(
  receivedAtMs: number,
  startedAtMs: number,
  finishedAtMs: number,
): string {
  return `gw;dur=${startedAtMs - receivedAtMs}, app;dur=${finishedAtMs - startedAtMs}`;
}

/** Whether `deps.activate` made a `binding` app live; never throws. */
async function activated(
  deps: GatewayDeps,
  app: RegisteredApp,
): Promise<boolean> {
  if (!deps.activate) return false;
  try {
    return await deps.activate(app);
  } catch (error) {
    // Still deploying, as far as this request knows: the next one retries.
    logEvent(
      "app.activate_failed",
      {
        app: app.appId,
        message: error instanceof Error ? error.message : String(error),
      },
      "warn",
    );
    return false;
  }
}

export async function handleGatewayRequest(
  request: Request,
  deps: GatewayDeps,
): Promise<Response> {
  const receivedAtMs = Date.now();
  const url = new URL(request.url);
  const parsed = parseHost(request.headers.get("host") ?? url.host);
  if (!parsed) {
    return json(400, { error: "missing_host" });
  }

  let app: RegisteredApp | null;
  try {
    app = await deps.resolveApp(parsed, deps.registry);
  } catch (error) {
    if (!(error instanceof UnroutableAppError)) throw error;
    return unroutableAppResponse(error);
  }
  if (!app) {
    // Base host (launcher) or unknown subdomain. In production this is handled
    // by the control-plane app before reaching here.
    return json(404, { error: "no_app_for_host", host: parsed.host });
  }
  if (app.status === "disabled") {
    return json(503, { error: "app_unavailable", status: app.status });
  }
  if (app.status === "binding" && (await activated(deps, app))) {
    app = { ...app, status: "active" };
  }
  if (app.status !== "active") {
    // Registered and mid-deploy: `pending` until its Worker is uploaded,
    // `binding` until a gateway version with its service binding serves.
    if (request.method === "GET" && wantsHtml(request)) {
      return appStartingPage(5);
    }
    const response = json(503, { error: "app_deploying", status: app.status });
    response.headers.set("retry-after", "5");
    response.headers.set("cache-control", "no-store");
    return response;
  }
  // A native client's first request: the metadata that names the
  // authorization server for this host (GET or HEAD; anything else is the
  // reserved 404 below). Only where the gateway runs one, and only on a
  // first-party host: a dispatch-tier host is no OAuth resource.
  if (
    deps.authorizationServer &&
    !deps.thirdParty &&
    (request.method === "GET" || request.method === "HEAD") &&
    isProtectedResourceMetadataPath(url.pathname)
  ) {
    return protectedResourceMetadata(deps.authorizationServer, app);
  }
  // A previous hostname of a renamed app: page loads move to the new host;
  // the rest is served here as before (see movedRedirect).
  if (app.movedTo) {
    const moved = movedRedirect(request, url, app.movedTo);
    if (moved) {
      logEvent("proxy.moved", {
        app: app.appId,
        from: app.hostname,
        to: app.movedTo,
      });
      return moved;
    }
  }
  // Decided once, here: the setup gate needs it before the auth logic does.
  // A bearer route is served to a bearer alone, so it is never public and
  // never an asset, whatever else the manifest says of the path (the
  // manifest refuses a path that is both, but a stored row is read here).
  const bearerMatch = matchBearerRoute(
    app.manifest.public,
    request.method,
    url.pathname,
  );
  const publicMatch = bearerMatch.public
    ? { public: false, reason: "bearer route" }
    : matchPublicRoute(app.manifest.public, request.method, url.pathname);
  // A public static file (`publicAssets`): a declared public route on the
  // same path keeps the public route's treatment, so it is only looked up
  // when no route matched.
  const assetMatch =
    publicMatch.public || bearerMatch.public
      ? { public: false }
      : matchPublicAsset(
          app.manifest.publicAssets,
          request.method,
          url.pathname,
        );
  // An app whose required settings aren't set doesn't open on a private
  // path, and nothing below reads a credential for it. Its declared public
  // routes and public assets stay up: nobody signs in to them, so the
  // dialog the gate sends people to would help no one, and a webhook or
  // badge that 503s while an operator finds a key is a broken
  // integration. The app answers for what isn't configured there.
  if (deps.needsSetup && !publicMatch.public && !assetMatch.public) {
    const refused = await deps.needsSetup({ app, request });
    if (refused) return refused;
  }
  // The tools contract is for the ToolBus over the service binding only (and
  // the SDK demands gateway-minted tokens anyway). Refuse it from outside,
  // and the event sink's delivery path with it.
  if (isReservedToolsPath(url.pathname) || isReservedEventsPath(url.pathname)) {
    return json(404, { error: "not_found" });
  }
  // OAuth discovery documents stay reserved on app hosts and answer 404,
  // before any public route is consulted: an app host is no OAuth resource
  // (the gateway's own /mcp is the only one), and an app must not be able to
  // publish protected-resource, authorization-server or OpenID metadata that
  // sends a person connecting its /mcp to an authorization server of its
  // choosing (see isReservedWellKnownPath for the fallback that reads them).
  if (isReservedWellKnownPath(url.pathname)) {
    return json(404, { error: "not_found" });
  }
  // Server functions only answer same-origin fetch() calls from TanStack's
  // client, on every method and before any auth (see serverFunctions.ts).
  const storedBase =
    "serverFnBase" in app.manifest ? app.manifest.serverFnBase : undefined;
  if (isServerFnPath(url.pathname, storedBase)) {
    const decision = evaluateServerFnRequest(request.headers);
    if (!decision.allowed) {
      // A person who followed a link to one reads a page, not JSON.
      if (request.method === "GET" && wantsHtml(request)) return notAPagePage();
      return json(403, { error: "server_fn_denied", reason: decision.reason });
    }
  }

  // A public asset reads no credential and forwards none: no identity (a
  // signed-in member's included), no public marker, no cookie and no
  // Authorization. The asset server answers a file in the bundle before
  // the Worker runs; anything else reaches the Worker carrying neither
  // header, and `everyApp()` answers 401. So a pattern can open static
  // files and never the app's code.
  if (assetMatch.public) {
    return proxyToApp(
      request,
      deps,
      app,
      stripInboundHeaders(request.headers),
      { receivedAtMs, mode: "asset" },
    );
  }

  // Cookie tossing (cookies.ts): refused before anything reads a session.
  if (
    hasDuplicateSessionCookie(
      request.headers,
      deps.authenticator.sessionCookieNames,
    )
  ) {
    logEvent("session.duplicate_cookie", { app: app.appId }, "warn");
    return json(401, {
      error: "unauthenticated",
      reason: "duplicate_session_cookie",
      message: DUPLICATE_SESSION_COOKIE_MESSAGE,
    });
  }

  const bearerPresent = hasBearerCredential(request.headers);
  const reservedBearerPresent = hasEveryAppBearer(request.headers);

  // A bearer route (`public: [{ path, bearer: true }]`) takes a bearer and nothing else: the
  // session cookie is refused there before anything reads it, on every
  // gateway, so the Cloudflare Access bypass these paths get for native
  // clients never serves a browser's ambient credential; and without a
  // bearer the answer is the challenge, never a login page and never the
  // public treatment.
  if (bearerMatch.public) {
    if (
      hasSessionCookie(request.headers, deps.authenticator.sessionCookieNames)
    ) {
      logEvent("session.cookie_on_bearer_route", { app: app.appId }, "warn");
      return bearerJson(
        401,
        {
          error: "unauthenticated",
          reason: "cookie_on_bearer_route",
          message:
            "This route takes a bearer token only; a browser session doesn't open it.",
        },
        deps,
        app,
        bearerPresent,
      );
    }
    if (!bearerPresent) {
      return bearerJson(
        401,
        { error: "unauthenticated", reason: "bearer_required" },
        deps,
        app,
        false,
      );
    }
  }

  // CSRF forgery needs an ambient credential to ride; a cookieless request
  // has none, and denying it here would turn the 401 + WWW-Authenticate
  // challenge (how a programmatic client learns it needs a token) into an
  // opaque 403 for every unauthenticated programmatic POST.
  const hasAmbientCookie = request.headers.has("cookie");

  // Private state-changing routes fail closed. Public routes also evaluate
  // CSRF, but a failure downgrades the request to anonymous below: this lets
  // webhooks and other programmatic clients through without ever forwarding a
  // cookie-authenticated member identity. A WebSocket handshake is a GET, but
  // browsers send the cookie on cross-origin handshakes too, so a
  // cookie-authenticated upgrade must come from the app's own Origin.
  const csrf =
    isWebSocketUpgrade(request.headers) && hasAmbientCookie && !bearerPresent
      ? evaluateWebSocketOrigin(parsed.host, request.headers.get("origin"))
      : evaluateCsrf(
          request.method,
          parsed.host,
          request.headers.get("origin"),
          request.headers.get("sec-fetch-site"),
        );
  if (
    !bearerPresent &&
    !csrf.allowed &&
    !publicMatch.public &&
    hasAmbientCookie
  ) {
    return json(403, { error: "csrf_denied", reason: csrf.reason });
  }
  const mode = publicMatch.public ? "public" : "user";

  // Public means auth-OPTIONAL, not auth-stripped: a logged-in member still
  // gets their identity on public routes (apps whose public surface overlaps
  // their signed-in surface — e.g. /:user booking pages next to a dashboard —
  // would otherwise serve members a logged-out page). Anonymous visitors and
  // signed-in non-members get the signed public marker instead.
  let session: AuthenticatedSession | null = null;
  if (csrf.allowed || bearerPresent) {
    try {
      session = await deps.authenticator.authenticate(request);
    } catch (error) {
      if (!publicMatch.public) throw error;
      console.error(
        `authentication failed for public app "${app.appId}"; continuing anonymously:`,
        error instanceof Error ? (error.stack ?? error.message) : error,
      );
    }
  }
  const access = session
    ? await deps.authenticator.hasAppAccess(session, app)
    : false;
  const allowed = access !== false;
  // The session the app sees: the one the authenticator let in with, which
  // may act under the app's own organization rather than the session's.
  if (session && typeof access === "object") session = access;
  const consumedBearer =
    session?.credential?.kind === "pat" ||
    session?.credential?.kind === "oauth";

  // Build the outbound request with all inbound trust headers stripped.
  // Public app surfaces may define their own bearer-token authentication
  // (APIs, webhooks, or ported OSS endpoints). The gateway does not interpret
  // that credential; it only forwards it on manifest-declared public routes
  // when the gateway did not consume it first.
  const outboundHeaders = prepareOutboundHeaders(
    request.headers,
    publicMatch.public,
    reservedBearerPresent || consumedBearer,
  );

  // The host answers /mcp itself only under `everyapp dev`, which serves
  // the app's tools from a local ToolBus at the exact path unless a public
  // route covers it. Deployed, the gateway's own /mcp is the one connector
  // and /mcp here is an ordinary private route (the app answers, usually
  // 404).
  const mcpServedHere =
    deps.interceptMcp !== undefined &&
    url.pathname === "/mcp" &&
    !publicMatch.public;
  // The one scope rule (session.ts): an app's own routes take full member
  // scope only, so apps never check scopes; where the ToolBus serves /mcp,
  // it also takes a token with an `mcp:` scope, and the ToolBus reads the
  // exact scopes. A narrower token's identity never reaches an app route:
  // on a private route it is refused, on a declared public route it is
  // served as anyone is, anonymously, since a narrow token must never get
  // less than no token.
  let anonymousByScope = false;
  if (session && allowed) {
    const scopeOk = mcpServedHere
      ? mayUseMcp(session.credential)
      : hasFullAppScope(session.credential);
    if (!scopeOk) {
      if (!publicMatch.public) {
        return json(403, { error: "forbidden", reason: "token_scope" });
      }
      anonymousByScope = true;
    }
  }

  if (session && allowed && !anonymousByScope) {
    if (mcpServedHere) {
      const served = await deps.interceptMcp!({ request, app, session });
      if (served) return withSecurityHeaders(served);
      // Nothing to serve (no catalog yet, or none readable): say so rather
      // than hand the request, an MCP-only token's included, to the app.
      return json(503, { error: "mcp_unavailable", app: app.appId });
    }
    // The launcher's warm-up, for someone who may open the app (signed in,
    // allowed, full scope: all checked above, as for a page). Answered
    // here: no identity is minted and the app's own code never runs.
    if (
      !deps.thirdParty &&
      request.method === "GET" &&
      url.pathname === WARM_PATH
    ) {
      return warmApp(request, deps, app, receivedAtMs);
    }
    // What the app needs of this person (an OAuth account it requires),
    // asked on its private routes only: a public route serves as it is.
    if (deps.needsConnection && !publicMatch.public) {
      const refused = await deps.needsConnection({ request, app, session });
      if (refused) return refused;
    }
    const identity = await mintIdentityJwt(deps.privateKeyPem, {
      subject: {
        sub: session.sub,
        email: session.email,
        orgId: session.orgId,
        orgRole: session.orgRole,
        orgName: session.orgName,
      },
      audience: audienceOf(deps, app),
      issuer: deps.issuer,
      channel: session.credential?.channel ?? "web",
      actor: session.credential?.actor
        ? { sub: session.credential.actor }
        : undefined,
      scopes: session.credential?.scopes,
      keyId: deps.keyId,
      now: deps.now,
    });
    outboundHeaders.set(IDENTITY_HEADER, identity);
  } else if (
    !anonymousByScope &&
    (reservedBearerPresent ||
      consumedBearer ||
      (bearerPresent && !publicMatch.public))
  ) {
    // A consumed (gateway-validated) credential without app access fails
    // closed on every route — downgrading it to anonymous public access would
    // mask revoked grants and mis-bound tokens.
    if (!session) {
      return bearerJson(
        401,
        { error: "unauthenticated" },
        deps,
        app,
        bearerPresent,
      );
    }
    return json(403, { error: "forbidden", reason: "no_app_access" });
  } else if (publicMatch.public) {
    // Signed marker, not a bare "1": the SDK verifies it, so a re-exposed app
    // worker cannot be tricked into public mode by a client-supplied header.
    // (Cached per app to half its TTL — see getPublicMarker.)
    const marker = await getPublicMarker(deps, app);
    outboundHeaders.set(PUBLIC_HEADER, marker);
  } else if (!session) {
    if (wantsHtml(request) && deps.thirdParty) {
      return withSecurityHeaders(await deps.thirdParty.startSession(request));
    }
    if (wantsHtml(request) && deps.loginUrl) {
      return withSecurityHeaders(
        new Response(null, {
          status: 302,
          headers: {
            location: `${deps.loginUrl}?return_to=${encodeURIComponent(url.toString())}`,
          },
        }),
      );
    }
    return bearerJson(
      401,
      { error: "unauthenticated" },
      deps,
      app,
      bearerPresent,
    );
  } else {
    // Signed in with a browser session, and this account can't open the
    // app. A page load gets a page that says so (refusalPage.ts); the app
    // and its organization are named only to someone signed in to that
    // organization.
    if (wantsHtml(request)) {
      return noAppAccessPage({
        email: session.email,
        host: parsed.host,
        named:
          session.orgId === app.organizationId
            ? {
                appName: app.manifest.name ?? app.appId,
                organizationName: session.orgName,
              }
            : undefined,
        launcherUrl: deps.launcherUrl,
      });
    }
    return json(403, { error: "forbidden", reason: "no_app_access" });
  }

  return proxyToApp(request, deps, app, outboundHeaders, {
    receivedAtMs,
    mode,
  });
}

/**
 * Wake the app's Worker ahead of a click. The launcher asks for
 * `GET /__everyapp/warm` on each app host when it loads, so opening an app
 * finds a connection to its host, this isolate's caches for it and the
 * app's isolate already there: a cold Worker costs a page load a few
 * hundred milliseconds, and the launcher is where people wait before they
 * click.
 *
 * Only for someone who may open the app, and only on a first-party host
 * (the launcher never asks a third-party one, and customer code is not
 * called for nothing): the caller checks all of that first, exactly as for
 * a page. The Worker is woken by a request that carries nothing: no
 * identity, no public marker, no cookie, no header or body of the
 * caller's. `everyApp()` answers it 401 before the app's handler runs, as
 * it does any request that reached it without the Gateway's word, so
 * waking an app runs none of its code and reads none of its data. Its
 * answer is dropped, whatever it is; the caller gets a 204 either way,
 * with the two durations a proxied response carries (`gw`, and `app` for
 * the wake itself).
 *
 * The launcher is another origin than the app's, and asks with `fetch` in
 * CORS mode (the mode that lets it leave a redirect unfollowed: a host
 * the browser hasn't passed Cloudflare Access on answers with one, and
 * signing in is the click's to do). So the 204 lets the launcher's origin,
 * and no other, read it: there is nothing in it, and without that a
 * browser logs every warm-up as a CORS error.
 */
async function warmApp(
  request: Request,
  deps: GatewayDeps,
  app: RegisteredApp,
  receivedAtMs: number,
): Promise<Response> {
  const startedAtMs = Date.now();
  let status = 0;
  try {
    const fetcher = (deps.fetcherFor ?? getAppFetcher)(deps.env, app);
    const woken = await fetcher.fetch(
      new Request(new URL(WARM_PATH, request.url), { redirect: "manual" }),
    );
    status = woken.status;
    await woken.body?.cancel();
  } catch {
    // An app that can't be reached is not warmed: the click finds that out
    // and says so. `status` stays 0 on the line below.
  }
  const finishedAtMs = Date.now();
  logEvent("proxy.warm", {
    app: app.appId,
    status,
    ms: finishedAtMs - startedAtMs,
    gatewayMs: startedAtMs - receivedAtMs,
  });
  const headers = new Headers({ "cache-control": "no-store", vary: "origin" });
  const origin = request.headers.get("origin");
  if (origin && deps.launcherUrl && origin === originOf(deps.launcherUrl)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-credentials", "true");
  }
  const response = withSecurityHeaders(
    new Response(null, { status: 204, headers }),
  );
  response.headers.append(
    "server-timing",
    serverTiming(receivedAtMs, startedAtMs, finishedAtMs),
  );
  return response;
}

/** The origin of a URL from the gateway's own settings; null when it isn't one. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Send the request on to the app's Worker with `outboundHeaders` (already
 * stripped of inbound trust headers, with the identity or marker set, or
 * neither for a public asset), and stamp the response.
 */
async function proxyToApp(
  request: Request,
  deps: GatewayDeps,
  app: RegisteredApp,
  outboundHeaders: Headers,
  { receivedAtMs, mode }: { receivedAtMs: number; mode: ProxyMode },
): Promise<Response> {
  const url = new URL(request.url);
  const outbound = new Request(request.url, {
    method: request.method,
    headers: outboundHeaders,
    body: request.body,
    redirect: "manual",
    // A new Request has no `cf`: pass the visitor's (country, ASN, …) on, so
    // the app sees what Cloudflare saw.
    // (Typed loosely: the CLI compiles this file without Workers types.)
    cf: (request as { cf?: unknown }).cf,
    // Preserve the WebSocket upgrade so 101s pass through the binding.
    ...(request.body ? { duplex: "half" } : {}),
  } as RequestInit);

  // A missing binding or a crashing app must surface as a clean gateway
  // error, never as an uncaught exception (Cloudflare's 1101 page).
  let response: Response;
  const startedAtMs = Date.now();
  try {
    const fetcher = (deps.fetcherFor ?? getAppFetcher)(deps.env, app);
    response = await fetcher.fetch(outbound);
  } catch (error) {
    if (error instanceof AppUnreachableError) {
      console.error(`app unreachable: ${error.message}`);
      logProxy({
        app,
        method: request.method,
        status: 503,
        receivedAtMs,
        startedAtMs,
        mode,
      });
      if (request.method === "GET" && wantsHtml(request)) {
        return appStartingPage(3);
      }
      const response = json(503, { error: "app_unreachable", app: app.appId });
      response.headers.set("retry-after", "3");
      response.headers.set("cache-control", "no-store");
      return response;
    }
    console.error(
      `app "${app.appId}" threw:`,
      error instanceof Error ? (error.stack ?? error.message) : error,
    );
    logProxy({
      app,
      method: request.method,
      status: 502,
      receivedAtMs,
      startedAtMs,
      mode,
    });
    return json(502, { error: "app_error", app: app.appId });
  }
  const finishedAtMs = Date.now();
  logProxy({
    app,
    method: request.method,
    status: response.status,
    receivedAtMs,
    startedAtMs,
    mode,
  });

  // A WebSocket 101 is rebuilt around the gateway's own end of a relay,
  // which closes the socket when its lifetime is up (webSocketLifetime.ts);
  // a third-party app's handshake first loses what it may not say.
  if (response.status === 101) {
    return relayWebSocket(
      deps.thirdParty ? stripThirdPartyAppHeaders(response) : response,
    );
  }
  const proxied = withSecurityHeaders(
    cacheFingerprintedAsset(
      request.method,
      url.pathname,
      deps.thirdParty ? stripThirdPartyAppHeaders(response) : response,
    ),
  );
  proxied.headers.append(
    "server-timing",
    serverTiming(receivedAtMs, startedAtMs, finishedAtMs),
  );
  return proxied;
}
