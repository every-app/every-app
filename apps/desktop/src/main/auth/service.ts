// Sign-in state for the app: which credentials are stored, the API client built on them, and the
// two ways in (Sign in with Every App, or a pasted personal access token). With no Gateway
// connected the app uses the library on this Mac (`LocalBackend`, src/main/library): to the rest
// of the app that is a sign-in too (`method: "local"`), with nobody to sign in. Electron-free, so
// the tests can drive it with a fake browser.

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

const EXPIRED = "Your sign-in expired. Sign in again.";
const TYPE_APP_URL = `Type the ${SCRIBE.label} app URL, like ${exampleBackendUrl(SCRIBE)}.`;

/** The library on this Mac, as the sign-in sees it (src/main/library `LocalLibrary`). */
export interface LocalBackend {
  /** The name its data is kept under; nothing listens there. */
  readonly appUrl: string;
  /** Answers /api/v1 in this process. */
  readonly fetch: Fetch;
  /** The bearer token its recorder server takes. */
  readonly token: string;
  /** Where the recorder posts a meeting's transcript, once that server listens. */
  readonly recorderUrl: string | undefined;
}

export interface AuthServiceOptions {
  store: SecretStore;
  /** What the app uses while no Gateway is connected. Without it, that is "signed out". */
  local?: LocalBackend;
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

/** The person signed out, or called the sign-in off, while it was being put in place. */
class SignedOutMeanwhile extends Error {}

export class AuthService extends EventEmitter<{ change: [AuthSnapshot] }> {
  private provider: AuthProvider | undefined;
  /** The provider in use is the library's on this Mac, not a Gateway's. */
  private local = false;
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
  /** Counts the times a sign-in was called off (`cancelSignIn`, which a sign-out and a new
   * browser sign-in do too): one still being checked or put in place when that comes isn't kept. */
  private cancels = 0;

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

  /** No Gateway is connected: the app is using the library on this Mac. Stays true while a
   * Gateway sign-in is under way, until it is put in place. */
  get onThisMac(): boolean {
    return this.local;
  }

  /** Where the recorder posts a meeting's transcript: the Scribe signed in to, or the library's
   * server on this Mac. */
  get recorderBase(): string | undefined {
    return this.local ? this.options.local?.recorderUrl : this.client?.appUrl;
  }

  /** Loads stored credentials; with none, the library on this Mac. A sign-in this build can't
   * decrypt, or one that expired in an earlier run, is signed out, with why: the person had a
   * Gateway, and its meetings aren't in the library. `dev`: credentials to use, unstored, when
   * none are stored (the dev sign-in). */
  restore(dev?: Credentials): void {
    this.options.store.load();
    const credentials = this.options.store.credentials;
    const unreadable =
      this.options.store.loadProblem === "unreadable"
        ? "This build can't read the saved sign-in (it was saved by a differently signed build). Sign in again."
        : undefined;
    if (credentials) this.use(credentials, false);
    else if (dev) this.use(dev, true);
    // There was a Gateway: its sign-in screen says why it is asked for again.
    else if (unreadable) this.set({ status: "signedOut", error: unreadable });
    else if (this.options.store.expiredAppUrl) this.set({ status: "signedOut", appUrl: this.options.store.expiredAppUrl, error: EXPIRED });
    else if (this.options.local) this.useLocal();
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
      // The library answering says nothing about a Gateway's sign-in, whose failure `error` then is.
      this.set({ email: me.email, orgName: me.orgName, ...(this.local ? {} : { error: undefined, needsEveryAppSignIn: undefined }) });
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
    const signOuts = this.signOuts;
    const cancels = this.cancels;
    const previous = this.snapshot.status === "signedIn" ? { ...this.snapshot, connecting: undefined } : undefined;
    const provider = this.provider;
    // The library on this Mac stays in use, and on screen, until the Gateway's sign-in is in place.
    if (this.local) this.set({ connecting: appUrl, error: undefined });
    else this.set({ status: "signingIn", appUrl, error: undefined, needsEveryAppSignIn: undefined });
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
      // Called off after the browser came back (while the grant was being fetched): the grant is
      // refused here like one called off later, so it is revoked and the window gets back what
      // it showed before.
      await this.replaceCredentials({ kind: "oauth", grant }, cancels).catch((error) => {
        // Not kept, so not left valid either.
        if (error instanceof SignedOutMeanwhile) void this.oauth.revoke(grant);
        throw error;
      });
      this.options.log?.(`signed in with Every App to ${new URL(appUrl).host}`);
      await this.loadMe();
    } catch (error) {
      // Signed out meanwhile (which also calls a sign-in in the browser off), or the sign-in this
      // one started over ended (it expired) or was replaced (a token landed): what the window
      // shows already, and there is nothing to go back to.
      if (signOuts !== this.signOuts || this.provider !== provider) {
        if (this.snapshot.connecting) this.set({ connecting: undefined });
        return;
      }
      // Cancelled for a newer attempt, which is what the window shows.
      if (this.signInAbort && this.signInAbort !== abort) return;
      // Called off, also while it was being put in place: back to what was there before.
      if (abort.signal.aborted || error instanceof SignedOutMeanwhile || (error instanceof AuthError && error.kind === "cancelled")) {
        this.set(
          previous
            ? { ...previous, error: previous.method === "local" ? undefined : previous.error, signIn: this.snapshot.signIn }
            : { status: "signedOut", error: undefined },
        );
        return;
      }
      this.options.log?.(`sign-in failed: ${errorMessage(error)}`);
      this.set(previous ? { ...previous, error: errorMessage(error), signIn: this.snapshot.signIn } : { status: "signedOut", appUrl, error: errorMessage(error) });
    } finally {
      server.stop();
      if (this.signInAbort === abort) this.signInAbort = undefined;
    }
  }

  /** Calls off the sign-in under way: the browser's, and a token that is still being checked. */
  cancelSignIn(): void {
    this.cancels++;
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
    const cancels = this.cancels;
    try {
      const me = await client.me();
      // Called off while the token was being checked ("Not now", a sign-out, a browser sign-in
      // started since): the person's last word, so it isn't put in place.
      if (cancels !== this.cancels) return;
      const signIn = await this.replaceCredentials({ kind: "token", appUrl, token }, cancels);
      // Another sign-in may have been waiting behind this one and be the one in place by now.
      if (this.snapshot.status !== "signedIn" || this.snapshot.signIn !== signIn) return;
      this.me = me;
      this.set({ email: me.email, orgName: me.orgName });
      this.options.log?.(`signed in with an access token to ${new URL(appUrl).host}`);
    } catch (error) {
      if (error instanceof SignedOutMeanwhile || cancels !== this.cancels) return;
      const needsEveryAppSignIn = error instanceof ApiError && error.kind === "accessLogin";
      const message =
        error instanceof ApiError && error.kind === "signedOut" ? `${SCRIBE.label} refused that token.` : errorMessage(error);
      // With the library on this Mac in use, the app itself needs no sign-in.
      this.set({ error: message, needsEveryAppSignIn: this.local ? undefined : needsEveryAppSignIn });
    }
  }

  /** Revokes an OAuth grant (best effort) and forgets the sign-in. The app goes on with the
   * library on this Mac; with that in use already there is nothing to sign out of. */
  async signOut(): Promise<void> {
    this.signOuts++;
    this.cancelSignIn();
    if (this.local) return;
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
      // window keeps its page and asks to sign in again instead of starting over. Also while a
      // browser sign-in is under way over a Gateway's sign-in that is still the one in use: it
      // was not the person's choice then either, and the library is no answer to it.
      const inUse = this.snapshot.status === "signedIn" || (!!this.provider && !this.local);
      this.clear(EXPIRED, inUse);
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
  private replaceCredentials(credentials: Credentials, cancels: number): Promise<number> {
    const signOuts = this.signOuts;
    const wanted = () => signOuts === this.signOuts && cancels === this.cancels;
    const mine = this.replacing.then(() => this.replaceCredentialsNow(credentials, wanted));
    this.replacing = mine.then(
      () => {},
      () => {},
    );
    return mine;
  }

  /**
   * Resolves to the new sign-in's number. `wanted`: false once the person signed out or called
   * the sign-in off after confirming it (while it waited its turn, or while the last copy was
   * being removed). That is their last word: the sign-in is not kept, and `SignedOutMeanwhile`
   * is thrown.
   */
  private async replaceCredentialsNow(credentials: Credentials, wanted: () => boolean): Promise<number> {
    if (!wanted()) throw new SignedOutMeanwhile();
    const old = this.ephemeral ? undefined : this.options.store.credentials;
    // Counted before anything is cleared for it: whatever the window held for the sign-in before
    // this one is over from here on, also when this one then fails.
    this.signIns++;
    const signIn = this.signIns;
    try {
      await this.options.beforeNewSignIn?.();
      if (!wanted()) throw new SignedOutMeanwhile();
      this.options.store.replaceCredentials(credentials);
    } catch (error) {
      // What the window held is closed by now, and the sign-in that was in place stays: it gets
      // the new number, so the window starts a copy for it again instead of keeping a closed one.
      this.set({ signIn });
      // Not wanted any more, also when the copy then couldn't be removed: what is there stays.
      throw wanted() ? error : new SignedOutMeanwhile();
    }
    this.use(credentials, false);
    // A new OAuth sign-in replaces an old one: revoke the old grant.
    if (old?.kind === "oauth" && (credentials.kind !== "oauth" || old.grant.refreshToken !== credentials.grant.refreshToken)) {
      void this.oauth.revoke(old.grant);
    }
    return signIn;
  }

  /**
   * No Gateway: the library on this Mac. `after`: a Gateway sign-in ended (not the one the app
   * started with), so the window starts a new copy, as for any other change of sign-in.
   */
  private useLocal(error?: string, after = false): void {
    const local = this.options.local!;
    this.ephemeral = false;
    this.local = true;
    this.provider = new AccessTokenAuthProvider(local.appUrl, local.token);
    // No `onApiOutcome`: a call answered on this Mac says nothing about the network.
    this.client = new ApiClient(this.provider, local.fetch);
    this.me = undefined;
    if (after) this.signIns++;
    this.snapshot = { status: "signedIn", method: "local", appUrl: local.appUrl, signIn: this.signIns, error };
    this.emit("change", this.snapshot);
  }

  private use(credentials: Credentials, ephemeral: boolean): void {
    this.ephemeral = ephemeral;
    this.local = false;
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
          // Refused: kept as an expiry from this moment, whoever asked (not every caller reports
          // the error to `handleError`), so a launch after it asks for this Gateway again.
          else store.expire(provider.appUrl);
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
    const gateway = !this.local;
    if (!this.ephemeral) {
      try {
        // An expiry is remembered, so the next launch asks for the sign-in again instead of
        // opening the library on this Mac as if there had been no Gateway.
        if (expired && appUrl && gateway) this.options.store.expire(appUrl);
        else this.options.store.setCredentials(undefined);
      } catch (e) {
        this.options.log?.(`couldn't clear the stored sign-in: ${errorMessage(e)}`);
      }
    }
    this.ephemeral = false;
    this.provider = undefined;
    this.client = undefined;
    this.me = undefined;
    this.local = false;
    // Signed out of the Gateway (not an expiry, which waits for a new sign-in in place): the
    // library on this Mac is what there is.
    if (!expired && this.options.local) return this.useLocal(error, true);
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
