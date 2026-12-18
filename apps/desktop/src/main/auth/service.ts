// Sign-in state for the app: which credentials are stored, the API client built on them, and the
// two ways in (Sign in with Every App, or a pasted personal access token). Electron-free, so the
// tests can drive it with a fake browser.

import { EventEmitter } from "node:events";
import type { AuthSnapshot } from "@shared/ipc";
import type { Me } from "@shared/api";
import { ApiClient, ApiError } from "../api/client";
import { AuthError } from "./errors";
import { LoopbackServer } from "./loopback";
import { OAuthClient, errorMessage, type Fetch } from "./oauth";
import { AccessTokenAuthProvider, OAuthAuthProvider, type AuthProvider, type Credentials } from "./providers";
import { CALLBACK_PATH } from "./redirect";
import { locateApp, type Located } from "./locate";
import { SignInFlow, touchClient } from "./signin";
import type { SecretStore } from "./store";
import { typedAppUrl } from "./url";
import { backendAppIds, exampleBackendUrl, SCRIBE } from "@shared/features";

const TYPE_APP_URL = `Type the ${SCRIBE.label} app URL, like ${exampleBackendUrl(SCRIBE)}.`;

export interface AuthServiceOptions {
  store: SecretStore;
  /** Opens the authorization URL in the system browser. */
  openBrowser: (url: string) => Promise<void> | void;
  fetchImpl?: Fetch;
  signInTimeoutMs?: number;
  /** Every /api/v1 call's outcome (undefined on success), for reachability. */
  onApiOutcome?: (error?: unknown) => void;
  /** Awaited before a new sign-in's credentials are kept (what was stored for the last one goes). */
  beforeNewSignIn?: () => Promise<void>;
  log?: (...parts: unknown[]) => void;
}

/** The person signed out while a sign-in they had confirmed was being put in place. */
class SignedOutMeanwhile extends Error {}

export class AuthService extends EventEmitter<{ change: [AuthSnapshot] }> {
  private provider: AuthProvider | undefined;
  private client: ApiClient | undefined;
  private me: Me | undefined;
  private snapshot: AuthSnapshot = { status: "signedOut" };
  private signInAbort: AbortController | undefined;
  private readonly oauth: OAuthClient;
  /** Credentials held only in memory (the dev sign-in), never written to the store. */
  private ephemeral = false;
  /** Counts the sign-ins made in this run (`AuthSnapshot.signIn`). */
  private signIns = 0;
  /** The sign-in being put in place, if any: the next one waits for it. */
  private replacing: Promise<void> = Promise.resolve();
  /** Counts the sign-outs the person asked for: a sign-in being put in place when one comes isn't kept. */
  private signOuts = 0;

  constructor(private readonly options: AuthServiceOptions) {
    super();
    this.oauth = new OAuthClient(options.fetchImpl);
  }

  get state(): AuthSnapshot {
    return this.snapshot;
  }

  get api(): ApiClient | undefined {
    return this.client;
  }

  get user(): Me | undefined {
    return this.me;
  }

  /** Loads stored credentials. A sign-in this build can't decrypt reads as signed out, with why. */
  restore(): void {
    this.options.store.load();
    const credentials = this.options.store.credentials;
    if (credentials) {
      this.use(credentials, false);
    } else if (this.options.store.loadProblem === "unreadable") {
      this.set({
        status: "signedOut",
        error: "This build can't read the saved sign-in (it was saved by a differently signed build). Sign in again.",
      });
    }
  }

  /** Uses credentials without storing them (the dev sign-in). */
  useEphemeral(credentials: Credentials): void {
    this.use(credentials, true);
  }

  /** A fresh access token, refreshed if near expiry; undefined when signed out. */
  async accessToken(): Promise<string | undefined> {
    const provider = this.provider;
    try {
      return await provider?.accessToken();
    } catch (error) {
      this.handleError(error, provider);
      return undefined;
    }
  }

  /** Forces a refresh for an OAuth sign-in (the helper's token was refused). */
  async freshAccessToken(): Promise<string | undefined> {
    const p = this.provider;
    try {
      if (p instanceof OAuthAuthProvider) return await p.freshAccessToken();
      return await p?.accessToken();
    } catch (error) {
      this.handleError(error, p);
      return undefined;
    }
  }

  /** Who's signed in; also proves the token works. */
  async loadMe(): Promise<Me | undefined> {
    const client = this.client;
    if (!client) return undefined;
    try {
      const me = await client.me();
      // Answered for a sign-in that has been replaced since: it says nothing about this one.
      if (this.client !== client) return undefined;
      this.me = me;
      this.set({ email: me.email, orgName: me.orgName, error: undefined, needsEveryAppSignIn: undefined });
      return me;
    } catch (error) {
      this.handleError(error, client);
      return undefined;
    }
  }

  /** The first screen's address, a Gateway's or the app's own: where to sign in (locate.ts). */
  locate(text: string): Promise<Located> {
    return locateApp(text, backendAppIds(SCRIBE), this.oauth, SCRIBE.label);
  }

  async signIn(appUrlText: string): Promise<void> {
    const appUrl = typedAppUrl(appUrlText);
    if (!appUrl) return this.set({ error: TYPE_APP_URL });
    this.cancelSignIn();
    const abort = new AbortController();
    this.signInAbort = abort;
    const previous = this.snapshot.status === "signedIn" ? this.snapshot : undefined;
    this.set({ status: "signingIn", appUrl, error: undefined, needsEveryAppSignIn: undefined });
    const server = new LoopbackServer();
    try {
      const port = await server.start();
      const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
      const flow = new SignInFlow(this.options.store, this.oauth);
      const grant = await flow.run(appUrl, redirectUri, async (url, expectation) => {
        const code = server.waitForCode(expectation, this.options.signInTimeoutMs ?? 10 * 60_000, abort.signal);
        code.catch(() => {}); // Awaited below; this only keeps an early failure from going unhandled.
        await this.options.openBrowser(url);
        return code;
      });
      if (abort.signal.aborted) return;
      await this.replaceCredentials({ kind: "oauth", grant }).catch((error) => {
        // Not kept, so not left valid either.
        if (error instanceof SignedOutMeanwhile) void this.oauth.revoke(grant);
        throw error;
      });
      this.options.log?.(`signed in with Every App to ${new URL(appUrl).host}`);
      await this.loadMe();
    } catch (error) {
      // Signed out is what the window shows already.
      if (error instanceof SignedOutMeanwhile) return;
      if (abort.signal.aborted || (error instanceof AuthError && error.kind === "cancelled")) {
        this.set(previous ? { ...previous, signIn: this.snapshot.signIn } : { status: "signedOut", error: undefined });
        return;
      }
      this.options.log?.(`sign-in failed: ${errorMessage(error)}`);
      this.set(previous ? { ...previous, error: errorMessage(error), signIn: this.snapshot.signIn } : { status: "signedOut", appUrl, error: errorMessage(error) });
    } finally {
      server.stop();
      if (this.signInAbort === abort) this.signInAbort = undefined;
    }
  }

  cancelSignIn(): void {
    this.signInAbort?.abort();
    this.signInAbort = undefined;
  }

  /** The fallback: the app URL plus a personal access token. Checked with /me before it's kept. */
  async signInWithToken(appUrlText: string, tokenText: string): Promise<void> {
    const appUrl = typedAppUrl(appUrlText);
    const token = tokenText.trim();
    if (!appUrl) return this.set({ error: TYPE_APP_URL });
    if (!token) return this.set({ error: "Paste an access token." });
    const client = new ApiClient(new AccessTokenAuthProvider(appUrl, token), this.options.fetchImpl);
    try {
      const me = await client.me();
      const signIn = await this.replaceCredentials({ kind: "token", appUrl, token });
      // Another sign-in may have been waiting behind this one and be the one in place by now.
      if (this.snapshot.status !== "signedIn" || this.snapshot.signIn !== signIn) return;
      this.me = me;
      this.set({ email: me.email, orgName: me.orgName });
      this.options.log?.(`signed in with an access token to ${new URL(appUrl).host}`);
    } catch (error) {
      if (error instanceof SignedOutMeanwhile) return;
      const needsEveryAppSignIn = error instanceof ApiError && error.kind === "accessLogin";
      const message =
        error instanceof ApiError && error.kind === "signedOut" ? `${SCRIBE.label} refused that token.` : errorMessage(error);
      this.set({ error: message, needsEveryAppSignIn });
    }
  }

  /** Revokes an OAuth grant (best effort) and forgets the sign-in. */
  async signOut(): Promise<void> {
    this.signOuts++;
    const credentials = this.ephemeral ? undefined : this.options.store.credentials;
    this.clear();
    if (credentials?.kind === "oauth") await this.oauth.revoke(credentials.grant);
  }

  /**
   * Maps API errors onto the sign-in state; returns whether it was a sign-in problem. `by`: the
   * client or provider that was asked. An error from one that is no longer in use (signed out, or
   * someone else signed in, while it was on its way) changes nothing.
   */
  handleError(error: unknown, by?: ApiClient | AuthProvider): boolean {
    if (by && by !== this.client && by !== this.provider) return false;
    if ((error instanceof ApiError && error.kind === "signedOut") || (error instanceof AuthError && error.kind === "signedOut")) {
      // The session ended under us (refresh refused, or a 401 after a refresh): "expired", so the
      // window keeps its page and asks to sign in again instead of starting over.
      const wasSignedIn = this.snapshot.status === "signedIn";
      this.clear("Your sign-in expired. Sign in again.", wasSignedIn);
      return true;
    }
    if (error instanceof ApiError && error.kind === "accessLogin") {
      this.set({ error: error.message, needsEveryAppSignIn: true });
      return true;
    }
    return false;
  }

  /**
   * One sign-in at a time: two that were confirmed together (a token pasted twice, a token while
   * the browser sign-in comes back) are each a sign-in of their own, with their own number, and
   * the second starts from nothing of the first's.
   */
  private replaceCredentials(credentials: Credentials): Promise<number> {
    const signOuts = this.signOuts;
    const mine = this.replacing.then(() => this.replaceCredentialsNow(credentials, signOuts));
    this.replacing = mine.then(
      () => {},
      () => {},
    );
    return mine;
  }

  /**
   * Resolves to the new sign-in's number. `signOuts`: how many sign-outs there had been when this
   * sign-in was confirmed. One since (while it waited its turn, or while the last copy was being
   * removed) is the person's last word: the sign-in is not kept, and `SignedOutMeanwhile` is thrown.
   */
  private async replaceCredentialsNow(credentials: Credentials, signOuts: number): Promise<number> {
    if (signOuts !== this.signOuts) throw new SignedOutMeanwhile();
    const old = this.ephemeral ? undefined : this.options.store.credentials;
    // Counted before anything is cleared for it: whatever the window held for the sign-in before
    // this one is over from here on, also when this one then fails.
    this.signIns++;
    const signIn = this.signIns;
    try {
      await this.options.beforeNewSignIn?.();
      if (signOuts !== this.signOuts) throw new SignedOutMeanwhile();
      this.options.store.replaceCredentials(credentials);
    } catch (error) {
      // What the window held is closed by now, and the sign-in that was in place stays: it gets
      // the new number, so the window starts a copy for it again instead of keeping a closed one.
      this.set({ signIn });
      // Signed out meanwhile, also when the copy then couldn't be removed: signed out is what stays.
      throw signOuts !== this.signOuts ? new SignedOutMeanwhile() : error;
    }
    this.use(credentials, false);
    // A new OAuth sign-in replaces an old one: revoke the old grant.
    if (old?.kind === "oauth" && (credentials.kind !== "oauth" || old.grant.refreshToken !== credentials.grant.refreshToken)) {
      void this.oauth.revoke(old.grant);
    }
    return signIn;
  }

  private use(credentials: Credentials, ephemeral: boolean): void {
    this.ephemeral = ephemeral;
    if (credentials.kind === "token") {
      this.provider = new AccessTokenAuthProvider(credentials.appUrl, credentials.token);
    } else {
      const store = this.options.store;
      const provider: AuthProvider = new OAuthAuthProvider(credentials.grant, this.oauth, {
        persist: (grant) => {
          // A refresh that answers after this sign-in ended (signed out, or replaced by another)
          // must not put it back in the store, over the next person's.
          if (ephemeral || this.provider !== provider) return;
          if (grant) store.setCredentials({ kind: "oauth", grant });
          else store.setCredentials(undefined);
        },
        forgetClient: (issuer) => store.forget(issuer),
        touchClient: (issuer) => touchClient(store, issuer),
      });
      this.provider = provider;
    }
    this.client = new ApiClient(this.provider, this.options.fetchImpl, this.options.onApiOutcome);
    this.me = undefined;
    this.snapshot = { status: "signedIn", method: credentials.kind, appUrl: this.provider.appUrl, signIn: this.signIns };
    this.emit("change", this.snapshot);
  }

  /** `expired`: not the person's choice; keeps the app URL and method (for "Sign in again"). */
  private clear(error?: string, expired = false): void {
    const { appUrl, method } = this.snapshot;
    if (!this.ephemeral) {
      try {
        this.options.store.setCredentials(undefined);
      } catch (e) {
        this.options.log?.(`couldn't clear the stored sign-in: ${errorMessage(e)}`);
      }
    }
    this.ephemeral = false;
    this.provider = undefined;
    this.client = undefined;
    this.me = undefined;
    // Still the sign-in that was on screen: only a new one (`use`) gets a new number.
    const signIn = this.snapshot.signIn;
    this.snapshot = expired ? { status: "signedOut", appUrl, method, error, expired: true, signIn } : { status: "signedOut", appUrl, error, signIn };
    this.emit("change", this.snapshot);
  }

  private set(patch: Partial<AuthSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.emit("change", this.snapshot);
  }
}
