import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, ApiError, isAccessLogin } from "../src/main/api/client";
import { AccessTokenAuthProvider, OAuthAuthProvider } from "../src/main/auth/providers";
import { OAuthClient, type OAuthGrant } from "../src/main/auth/oauth";
import { AuthService } from "../src/main/auth/service";
import { decodeEvent, decodeMe, decodeMeetingList, decodeUpcoming, flexibleDate, isMeeting } from "@shared/api";
import { FakeServer } from "./fakeServer";
import { SecretStore } from "../src/main/auth/store";
import { fakeCipher, tempStore } from "./helpers";

let fake: FakeServer;
beforeEach(async () => {
  fake = await new FakeServer().start();
});
afterEach(async () => {
  await fake.stop();
});

function grantFor(accessToken: string, refreshToken?: string): OAuthGrant {
  fake.clients.add("c1");
  if (refreshToken) fake.refreshTokens.set(refreshToken, "c1");
  return { appUrl: fake.origin, issuer: fake.issuer, tokenEndpoint: `${fake.issuer}/token`, revocationEndpoint: `${fake.issuer}/revoke`, clientId: "c1", resource: fake.origin, accessToken, refreshToken };
}

describe("API client", () => {
  it("sends the bearer and reads /me, meetings CRUD", async () => {
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_good"));
    expect(await api.me()).toMatchObject({ email: "ben@example.com", orgName: "Every", id: "7", googleConnected: true });
    const id = await api.createMeeting({ title: "Standup", startsAt: "2026-11-01T10:00:00Z", calendarEventId: "ev1" });
    expect((await api.meetings()).map((m) => m.id)).toEqual([id]);
    expect(await api.meeting(id)).toMatchObject({ id, title: "Standup", segments: [], shareLinks: [] });
    expect(await api.updateMeeting(id, { title: "Daily", visibility: "team" })).toMatchObject({ title: "Daily", visibility: "team" });
    await api.finish(id);
    await api.finish(id); // 404 for an already-finished meeting is done too
    expect(fake.finished).toEqual([id]);
    expect(fake.requests.find((r) => r.path === "/api/v1/me")!.headers.authorization).toBe("Bearer epat_good");
  });

  it("asks for the whole local copy, and reads a Scribe without that route as null", async () => {
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_good"));
    expect(await api.sync()).toMatchObject({ version: "v1", viewer: { id: "7" } });
    expect(await api.sync("v1")).toEqual({ version: "v1", unchanged: true });
    expect(fake.requests.at(-1)!.path).toBe("/api/v1/sync?have=v1");
    // An older Scribe: 404, or 406 because the request asked for JSON and its "no such page" is HTML.
    for (const status of [404, 406]) {
      fake.syncStatus = status;
      expect(await api.sync()).toBeNull();
    }
    fake.syncStatus = 500;
    await expect(api.sync()).rejects.toMatchObject({ kind: "server", status: 500 });
  });

  it("refreshes once on a 401 and retries with the new token", async () => {
    const grant = grantFor("expired_token", "rt_seed");
    let persisted: OAuthGrant | undefined;
    const api = new ApiClient(new OAuthAuthProvider(grant, new OAuthClient(), { persist: (g) => void (persisted = g) }));
    const me = await api.me();
    expect(me.email).toBe("ben@example.com");
    const calls = fake.requests.map((r) => r.path);
    expect(calls).toEqual(["/api/v1/me", "/gw/token", "/api/v1/me"]);
    expect(persisted?.refreshToken).not.toBe("rt_seed");
  });

  it("a refused personal access token is a sign-out", async () => {
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_bad"));
    await expect(api.me()).rejects.toMatchObject({ kind: "signedOut" });
  });

  it("a refused refresh is a sign-out", async () => {
    const api = new ApiClient(new OAuthAuthProvider(grantFor("expired", "rt_gone_unknown_to_server"), new OAuthClient(), { persist: () => {} }));
    fake.refreshTokens.clear();
    await expect(api.me()).rejects.toMatchObject({ kind: "signedOut" });
  });

  it("spots Cloudflare Access: a redirect to its login", async () => {
    fake.accessMode = "redirect";
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_good"));
    await expect(api.me()).rejects.toMatchObject({ kind: "accessLogin" });
  });

  it("spots Cloudflare Access: its page on a 401 is not a sign-out", async () => {
    fake.accessMode = "page401";
    const grant = grantFor("at", "rt_x");
    const api = new ApiClient(new OAuthAuthProvider(grant, new OAuthClient(), { persist: () => {} }));
    await expect(api.me()).rejects.toMatchObject({ kind: "accessLogin" });
    expect(fake.requests.some((r) => r.path === "/gw/token")).toBe(false);
  });

  it("isAccessLogin leaves ordinary responses alone", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(isAccessLogin({ status: 200, headers: h({ "content-type": "application/json" }), url: "https://talk.x" }, "{}")).toBe(false);
    expect(isAccessLogin({ status: 302, headers: h({ location: "https://talk.x/login" }), url: "https://talk.x" }, "")).toBe(false);
    expect(isAccessLogin({ status: 200, headers: h({}), url: "https://team.cloudflareaccess.com/x" }, "")).toBe(true);
    expect(isAccessLogin({ status: 302, headers: h({ location: "/cdn-cgi/access/login" }), url: "https://talk.x" }, "")).toBe(true);
  });

  it("token sign-in behind Access says Sign in with Every App is needed", async () => {
    fake.accessMode = "redirect";
    const auth = new AuthService({ store: tempStore().store, openBrowser: () => {} });
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state.status).toBe("signedOut");
    expect(auth.state.needsEveryAppSignIn).toBe(true);
  });

  it("a new sign-in waits for what was kept for the last one to go, before its credentials are stored", async () => {
    const { store } = tempStore();
    const order: string[] = [];
    const auth = new AuthService({
      store,
      openBrowser: () => {},
      beforeNewSignIn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`wiped (stored: ${store.credentials ? "yes" : "no"})`);
      },
    });
    auth.on("change", (a) => a.status === "signedIn" && order.push("signed in"));
    await auth.signInWithToken(fake.origin, "epat_bad");
    expect(order).toEqual([]);
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(order.slice(0, 2)).toEqual(["wiped (stored: no)", "signed in"]);
    expect(order.filter((step) => step.startsWith("wiped"))).toHaveLength(1);
  });

  it("a sign-in is refused, and nothing is kept, when the last sign-in's copy can't be removed", async () => {
    const { store } = tempStore();
    const auth = new AuthService({
      store,
      openBrowser: () => {},
      beforeNewSignIn: () => Promise.reject(new Error("Couldn't remove the last sign-in's notes from this Mac.")),
    });
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state.status).not.toBe("signedIn");
    expect(auth.state.error).toBe("Couldn't remove the last sign-in's notes from this Mac.");
    expect(store.credentials).toBeUndefined();
  });

  it("numbers the sign-ins of a run, so the window can tell one from the next at the same address", async () => {
    const { store } = tempStore();
    const auth = new AuthService({ store, openBrowser: () => {} });
    await auth.signInWithToken(fake.origin, "epat_bad");
    expect(auth.state.signIn ?? 0).toBe(0);
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state).toMatchObject({ status: "signedIn", signIn: 1 });
    await auth.loadMe();
    expect(auth.state).toMatchObject({ email: "ben@example.com", signIn: 1 });
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state).toMatchObject({ status: "signedIn", signIn: 2 });
  });

  it("two sign-ins confirmed at the same moment are still one after the other, each with its own number", async () => {
    const { store } = tempStore();
    const steps: string[] = [];
    const auth = new AuthService({
      store,
      openBrowser: () => {},
      beforeNewSignIn: async () => {
        steps.push("wipe starts");
        await new Promise((resolve) => setTimeout(resolve, 5));
        steps.push("wipe done");
      },
    });
    auth.on("change", (a) => a.status === "signedIn" && !a.email && steps.push(`signed in ${a.signIn}`));
    await Promise.all([auth.signInWithToken(fake.origin, "epat_good"), auth.signInWithToken(fake.origin, "epat_good")]);
    expect(steps).toEqual(["wipe starts", "wipe done", "signed in 1", "wipe starts", "wipe done", "signed in 2"]);
    expect(auth.state).toMatchObject({ status: "signedIn", signIn: 2, email: "ben@example.com" });
  });

  it("a sign-in that expires keeps its number, so the window keeps its copy while it asks to sign in again", async () => {
    const { store } = tempStore();
    const auth = new AuthService({ store, openBrowser: () => {} });
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.handleError(new ApiError("signedOut", "You're signed out. Sign in again."))).toBe(true);
    expect(auth.state).toMatchObject({ status: "signedOut", expired: true, signIn: 1 });
  });

  it("a sign-in that expires while the next one's wipe runs keeps its number; the next one gets its own", async () => {
    const { store } = tempStore();
    let wiping = () => {};
    let wipeDone = () => {};
    const started = new Promise<void>((resolve) => (wiping = resolve));
    let slow = false;
    const auth = new AuthService({
      store,
      openBrowser: () => {},
      beforeNewSignIn: async () => {
        if (!slow) return;
        wiping();
        await new Promise<void>((resolve) => (wipeDone = resolve));
      },
    });
    await auth.signInWithToken(fake.origin, "epat_good");
    slow = true;
    const next = auth.signInWithToken(fake.origin, "epat_good");
    await started;
    expect(auth.handleError(new ApiError("signedOut", "You're signed out. Sign in again."))).toBe(true);
    expect(auth.state).toMatchObject({ status: "signedOut", expired: true, signIn: 1 });
    wipeDone();
    await next;
    expect(auth.state).toMatchObject({ status: "signedIn", signIn: 2, email: "ben@example.com" });
  });

  it("signing out while a confirmed sign-in is being put in place is the last word: nobody is signed in, nothing is stored", async () => {
    const { store } = tempStore();
    let wiping = () => {};
    let wipeDone = () => {};
    const started = new Promise<void>((resolve) => (wiping = resolve));
    let slow = false;
    let confirmed = 0;
    const auth = new AuthService({
      store,
      openBrowser: () => {},
      // Counts the tokens Scribe has taken: each is a confirmed sign-in from there on.
      fetchImpl: async (input, init) => {
        const response = await fetch(input, init);
        const body = await response.arrayBuffer();
        confirmed++;
        return new Response(body, response);
      },
      beforeNewSignIn: async () => {
        if (!slow) return;
        wiping();
        await new Promise<void>((resolve) => (wipeDone = resolve));
      },
    });
    await auth.signInWithToken(fake.origin, "epat_good");
    slow = true;
    // Two sign-ins are confirmed: the first is removing the last copy, the second waits its turn.
    const next = auth.signInWithToken(fake.origin, "epat_good");
    const behind = auth.signInWithToken(fake.origin, "epat_good");
    await started;
    await expect.poll(() => confirmed).toBe(3);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await auth.signOut();
    expect(auth.state.status).toBe("signedOut");
    wipeDone();
    await Promise.all([next, behind]);
    expect(auth.state.status).toBe("signedOut");
    expect(auth.state.error).toBeUndefined();
    expect(auth.api).toBeUndefined();
    expect(store.credentials).toBeUndefined();

    // A sign-in confirmed after that is kept as ever.
    slow = false;
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state).toMatchObject({ status: "signedIn", email: "ben@example.com" });
    expect(store.credentials).toMatchObject({ kind: "token" });
  });

  it("signing out while the last copy is being removed is the last word also when the copy then can't be removed", async () => {
    const { store } = tempStore();
    let wiping = () => {};
    let wipeFails = () => {};
    const started = new Promise<void>((resolve) => (wiping = resolve));
    let slow = false;
    const auth = new AuthService({
      store,
      openBrowser: () => {},
      beforeNewSignIn: async () => {
        if (!slow) return;
        wiping();
        await new Promise<void>((_, reject) => (wipeFails = () => reject(new Error("Couldn't remove the last sign-in's notes from this Mac."))));
      },
    });
    await auth.signInWithToken(fake.origin, "epat_good");
    slow = true;
    const next = auth.signInWithToken(fake.origin, "epat_good");
    await started;
    await auth.signOut();
    wipeFails();
    await next;
    expect(auth.state.status).toBe("signedOut");
    expect(auth.state.error).toBeUndefined();
    expect(auth.api).toBeUndefined();
    expect(store.credentials).toBeUndefined();
  });

  it("when the last copy can't be removed, the sign-in that stays gets a new number: the window opens a copy for it again", async () => {
    const { store } = tempStore();
    let fail = false;
    const auth = new AuthService({
      store,
      openBrowser: () => {},
      beforeNewSignIn: () => (fail ? Promise.reject(new Error("Couldn't remove the last sign-in's notes from this Mac.")) : Promise.resolve()),
    });
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state).toMatchObject({ status: "signedIn", signIn: 1 });
    fail = true;
    await auth.signInWithToken(fake.origin, "epat_good");
    // Still the first sign-in (its credentials are the ones kept), told why, on a new number.
    expect(auth.state).toMatchObject({ status: "signedIn", signIn: 2, error: "Couldn't remove the last sign-in's notes from this Mac." });
    expect(store.credentials).toEqual({ kind: "token", appUrl: fake.origin, token: "epat_good" });
  });

  it("a new sign-in that can't be kept leaves the one before it in place, in memory and on disk", async () => {
    let locked = false;
    const cipher = {
      ...fakeCipher,
      encrypt: (plain: string) => {
        if (locked) throw new Error("The Keychain is locked.");
        return fakeCipher.encrypt(plain);
      },
    };
    const { store, path } = tempStore(cipher);
    const auth = new AuthService({ store, openBrowser: () => {} });
    await auth.signInWithToken(fake.origin, "epat_good");
    const hers = { kind: "token", appUrl: fake.origin, token: "epat_good" };

    fake.accessTokens.add("epat_other");
    locked = true;
    await auth.signInWithToken(fake.origin, "epat_other");
    // Still the first sign-in, on a new number (the window's copy was closed for the new one).
    expect(auth.state).toMatchObject({ status: "signedIn", signIn: 2, error: "The Keychain is locked." });
    expect(store.credentials).toEqual(hers);
    expect((await auth.loadMe())?.email).toBe("ben@example.com");
    // A later write of something else doesn't keep the sign-in that was refused.
    locked = false;
    store.save("client-1", "https://gateway.example.com", 1);
    const reopened = new SecretStore(path, fakeCipher);
    reopened.load();
    expect(reopened.credentials).toEqual(hers);
  });

  /** A signed-in service whose stored OAuth sign-in needs a refresh, and whose refresh answers only when `answer()` is called. */
  function withSlowRefresh() {
    const { store } = tempStore();
    store.setCredentials({ kind: "oauth", grant: grantFor("expired_token", "rt_seed") });
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const fetchImpl: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      if (String(input).endsWith("/token")) await held;
      return response;
    };
    const auth = new AuthService({ store, openBrowser: () => {}, fetchImpl });
    auth.restore();
    return { store, auth, answer };
  }

  it("a refresh that answers after someone else signed in doesn't put the old sign-in back", async () => {
    const { store, auth, answer } = withSlowRefresh();
    const old = auth.loadMe();
    await expect.poll(() => fake.requests.some((r) => r.path === "/gw/token")).toBe(true);
    await auth.signInWithToken(fake.origin, "epat_good");
    answer();
    expect(await old).toBeUndefined();
    expect(store.credentials).toEqual({ kind: "token", appUrl: fake.origin, token: "epat_good" });
    expect(auth.state).toMatchObject({ status: "signedIn", method: "token", signIn: 1 });
  });

  it("a refresh refused after someone else signed in doesn't sign them out", async () => {
    const { store, auth, answer } = withSlowRefresh();
    fake.refreshTokens.clear();
    const old = auth.loadMe();
    await expect.poll(() => fake.requests.some((r) => r.path === "/gw/token")).toBe(true);
    await auth.signInWithToken(fake.origin, "epat_good");
    answer();
    expect(await old).toBeUndefined();
    expect(store.credentials).toEqual({ kind: "token", appUrl: fake.origin, token: "epat_good" });
    expect(auth.state).toMatchObject({ status: "signedIn", method: "token" });
    expect(auth.state.error).toBeUndefined();
  });

  it("token sign-in checks the token with /me before keeping it", async () => {
    const { store } = tempStore();
    const auth = new AuthService({ store, openBrowser: () => {} });
    await auth.signInWithToken(fake.origin, "epat_bad");
    expect(auth.state.error).toBe("Scribe refused that token.");
    expect(store.credentials).toBeUndefined();
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state).toMatchObject({ status: "signedIn", method: "token", email: "ben@example.com" });
    expect(store.credentials).toEqual({ kind: "token", appUrl: fake.origin, token: "epat_good" });
  });

  it("calendar not connected (409) reads as connected: false", async () => {
    fake.upcomingStatus = 409;
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_good"));
    expect(await api.upcoming()).toEqual({ events: [], connected: false, connectUrl: undefined });
  });

  it("nothing to connect (409 with a reason) says why and to whom", async () => {
    fake.upcomingStatus = 409;
    fake.upcomingBody = {
      events: [],
      connected: false,
      connectUrl: null,
      calendar: { available: false, reason: "not_configured", setup: "Google Workspace isn't set up on this Gateway.", admin: true, providersUrl: "https://gateway.test/admin/providers" },
    };
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_good"));
    expect(await api.upcoming()).toEqual({
      events: [],
      connected: false,
      connectUrl: undefined,
      reconnect: undefined,
      admin: true,
      providersUrl: "https://gateway.test/admin/providers",
      issue: { reason: "not_configured", detail: "Google Workspace isn't set up on this Gateway." },
    });
    // A Scribe from before 2026-12 says only `available: false`.
    fake.upcomingBody = { events: [], connected: false, connectUrl: null, calendar: { available: false } };
    expect((await api.upcoming()).issue).toEqual({ reason: "unavailable", detail: undefined });
    // Not connected, with a link: no issue.
    fake.upcomingBody = { events: [], connected: false, connectUrl: "https://gateway.test/connect/google-workspace?app=scribe", calendar: { available: true, connected: false, reconnect: true, connectUrl: "https://gateway.test/connect/google-workspace?app=scribe" } };
    const notConnected = await api.upcoming();
    expect(notConnected).toMatchObject({ connected: false, reconnect: true, connectUrl: "https://gateway.test/connect/google-workspace?app=scribe" });
    expect(notConnected.issue).toBeUndefined();
  });

  it("connected but unreadable (502) comes back as an issue, not an error", async () => {
    fake.upcomingStatus = 502;
    fake.upcomingBody = {
      error: "google_error",
      events: [],
      connected: true,
      calendar: { available: true, connected: true, admin: false },
      problem: { reason: "api_disabled", detail: "Google Calendar API has not been used in project 1.", connectUrl: null },
    };
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_good"));
    expect(await api.upcoming()).toMatchObject({ events: [], connected: true, admin: false, issue: { reason: "api_disabled", detail: "Google Calendar API has not been used in project 1." } });
    // A Scribe from before 2026-12 sends only the Gateway's code.
    fake.upcomingBody = { error: "integration_not_connected", events: [], connected: true, calendar: { available: true, connected: true } };
    expect((await api.upcoming()).issue).toEqual({ reason: "reconnect" });
    fake.upcomingBody = { error: "integration_upstream_failed", events: [], connected: true };
    expect((await api.upcoming()).issue).toEqual({ reason: "unreachable" });
    // A 502 that says nothing about the calendar is still an error.
    fake.upcomingBody = { error: "bad_gateway" };
    await expect(api.upcoming()).rejects.toBeInstanceOf(ApiError);
  });

  it("other server errors carry status and code", async () => {
    const api = new ApiClient(new AccessTokenAuthProvider(fake.origin, "epat_good"));
    const error = await api.meeting("nope").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: "server", status: 404, code: "not_found" });
  });
});

describe("lenient decoders", () => {
  it("reads /me flat or nested", () => {
    expect(decodeMe({ email: "a@b", googleConnected: true })).toMatchObject({ email: "a@b", googleConnected: true });
    expect(decodeMe({ user: { id: "u" }, google: { connected: false, connectUrl: "https://c" } })).toMatchObject({ id: "u", connectUrl: "https://c" });
  });
  it("reads dates as ISO or epoch", () => {
    expect(flexibleDate("2026-11-01T10:00:00Z")?.toISOString()).toBe("2026-11-01T10:00:00.000Z");
    expect(flexibleDate(1_793_000_000)?.getTime()).toBe(1_793_000_000_000);
    expect(flexibleDate(1_793_000_000_000)?.getTime()).toBe(1_793_000_000_000);
    expect(flexibleDate("soon")).toBeUndefined();
  });
  it("reads events in Google's shape and the API's", () => {
    const e = decodeEvent({ id: 5, summary: "Sync", startsAt: "2026-11-01T10:00:00Z", attendees: ["a@x", { email: "b@x", self: true }], hangoutLink: "https://meet" });
    expect(e).toMatchObject({ id: "5", title: "Sync", conferenceUrl: "https://meet", attendees: [{ email: "a@x" }, { email: "b@x", self: true }] });
    expect(decodeEvent({ id: "x" })).toBeUndefined();
    expect(decodeUpcoming([{ id: "1", start: "2026-11-01T10:00:00Z" }])).toMatchObject({ connected: true, events: [{ id: "1" }] });
    expect(decodeUpcoming({ items: [], connectUrl: "https://c" })).toMatchObject({ connected: false });
    expect(decodeMeetingList([{ id: 1 }])).toEqual([{ id: "1", title: "Untitled meeting", startsAt: undefined, endsAt: undefined, status: undefined, visibility: undefined, url: undefined }]);
  });
  it("knows what's a meeting", () => {
    const base = { id: "1", title: "t", start: "2026-11-01T10:00:00Z" };
    expect(isMeeting({ ...base, attendees: [], conferenceUrl: "https://z" })).toBe(true);
    expect(isMeeting({ ...base, attendees: [{ email: "me", self: true }] })).toBe(false);
    expect(isMeeting({ ...base, attendees: [{ email: "me", self: true }, { email: "you", self: false }] })).toBe(true);
    expect(isMeeting({ ...base, attendees: [{ email: "a" }] })).toBe(false);
    expect(isMeeting({ ...base, attendees: [{ email: "a" }, { email: "b" }] })).toBe(true);
  });
});
