import { cn } from "cn";
import { ArrowClockwiseIcon, ArrowUpRightIcon, CaretDownIcon, CheckIcon, CopyIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../components/ui/button";
import type { PermissionKind, Permissions, PermissionStatus } from "../types";
import { TITLE_BAR_HEIGHT, TitleBar } from "./AppFrame";
import { permissionDetail, permissionInfo } from "./SettingsScreen";
import { DictationSetup, SpeechSetup, type DictationSetupProps, type SpeechSetupProps } from "./DictationSetup";

/**
 * First run, one job per screen: 1 let Scribe listen (permissions), 2 get the speech model
 * (meetings and dictation), 3 type with your voice (dictation, skippable). The app's home page
 * follows: everything is kept on this Mac, and a Gateway is optional (`optionalGateway`).
 *
 * "Connect a Gateway" (from Settings, or where a feature needs one) is the `gateway` step on its
 * own, with a way back. When the Gateway answers but hasn't got the app yet, one more step asks
 * to install it (sign-in waits for it: a desktop sign-in is for one app).
 *
 * Without `optionalGateway` (the library on this Mac couldn't be opened), the Gateway comes
 * first, as step 1 of 4.
 *
 * The window is two halves: Every App's brand panel on the left (always the brand's dark forest,
 * in both themes) and one job per screen on the right. The panel's headline and the right side's
 * heading start at the same height on every screen.
 */
export type OnboardingStep = "gateway" | "permissions" | "add-app" | "speech" | "dictation";

/** Onboarding's setup commands, by id; the app copies them (the window can't write free text). */
export type SetupCommandId = "cli" | "gateway" | "scribe";

export interface OnboardingScreenProps {
  step: OnboardingStep;
  /** The feature onboarding is for, e.g. "Scribe". */
  appName: string;
  /**
   * The app works on this Mac without a Gateway: first run is three steps with no Gateway step,
   * and the `gateway` and `add-app` steps are an optional extra opened later.
   */
  optionalGateway?: boolean;
  /** With `optionalGateway`, on the `gateway` and `add-app` steps: on with the library on this Mac. */
  onNotNow?: () => void;
  /**
   * With `optionalGateway`, on the `gateway` step: a Gateway was connected and its sign-in ended
   * (it expired, or this build can't read it). The `gateway` step asks for it again and doesn't
   * pitch one or explain how to set one up, and `onNotNow` reads "Use this Mac without a Gateway",
   * on `add-app` too. The person has a Gateway, so permissions read as with one.
   */
  signInAgain?: boolean;

  /* gateway */
  address?: string;
  onAddressChange?: (address: string) => void;
  onConnect?: () => void;
  /** "checking": looking at the address; "browser": waiting for the sign-in in the browser. */
  connecting?: "checking" | "browser" | null;
  onCancelConnect?: () => void;
  error?: string | null;
  /** A token sign-in, for local development: offered only for a plain http:// address. */
  onSubmitToken?: (token: string) => void;
  defaultShowToken?: boolean;
  setupCommands?: Record<SetupCommandId, string>;
  onCopyCommand?: (id: SetupCommandId) => void;
  copiedCommand?: SetupCommandId | null;
  guideUrl?: string;
  /** Open "No Gateway yet?" from the start (the playground). */
  defaultShowSetup?: boolean;

  /* permissions */
  permissions?: Permissions;
  /** System audio was asked for: macOS can't report the grant, so this is as far as we know. */
  systemAudioAsked?: boolean;
  onGrant?: (kind: PermissionKind) => void;
  onContinue?: () => void;
  onLater?: () => void;

  /* speech: how speech becomes text, after the sign-in (SpeechSetup) */
  speech?: SpeechSetupProps;
  /* dictation: the skippable last step (DictationSetup) */
  dictation?: DictationSetupProps;

  /* add-app */
  gatewayHost?: string;
  onCheckAgain?: () => void;
  checking?: boolean;
}

/** The Every App mark (the pine tree). Bundled: the window's CSP allows 'self' and data: images. */
const MARK_URL = new URL("../assets/everyapp-mark.png", import.meta.url).href;

export function EveryAppLogo({ className }: { className?: string }) {
  return (
    <img
      src={MARK_URL}
      alt="Every App"
      draggable={false}
      className={cn("size-11 rounded-[26%] shadow-[0_0_0_0.5px_rgb(0_0_0/0.25)]", className)}
    />
  );
}

/** Every App's brand colour, the landing page's background. The panel keeps it in both themes. */
const FOREST = "#0a0f0d";
/** Where both halves start their text: the panel's optical centre, a little above the middle. */
const TOP = "27vh";
/** The step label above the heading, so the heading (not the label) lines up with the panel's headline. */
const EYEBROW = 28;
/** The card's inner padding, which sits between its top edge and the step label. */
const CARD_PAD = 32;

const H2 = "o-ob-h";
const LEAD = "o-ob-lead";

export function OnboardingScreen(props: OnboardingScreenProps) {
  const order: OnboardingStep[] = props.optionalGateway ? ["permissions", "speech", "dictation"] : ["gateway", "permissions", "speech", "dictation"];
  const at = order.indexOf(props.step);
  const eyebrow =
    props.step === "add-app" ? "One more thing" : at >= 0 ? `Step ${at + 1} of ${order.length}` : props.signInAgain ? "Signed out" : "Optional";
  return (
    <div className="o-area-auth o-mac-ob">
      <BrandPanel appName={props.appName} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TitleBar />
        <div
          className="o-mac-ob-scroll"
          style={{ paddingTop: `max(16px, calc(${TOP} - ${TITLE_BAR_HEIGHT + EYEBROW + CARD_PAD}px))` }}
        >
          <div className="o-panel o-thick o-cast o-mac-ob-card">
            <p className="o-mac-ob-eyebrow">{eyebrow}</p>
            {props.step === "gateway" &&
              (props.connecting === "browser" ? <Browser {...props} /> : <Connect {...props} />)}
            {props.step === "permissions" && <Grant {...props} />}
            {props.step === "add-app" && <AddApp {...props} />}
            {props.step === "speech" && props.speech && <SpeechSetup {...props.speech} />}
            {props.step === "dictation" && props.dictation && <DictationSetup {...props.dictation} />}
          </div>
        </div>
      </div>
    </div>
  );
}

/* The brand panel ------------------------------------------------------------------- */

function BrandPanel({ appName }: { appName: string }) {
  return (
    <aside
      aria-label="Every App"
      className="drag-region flex w-[34%] min-w-[300px] max-w-[400px] shrink-0 flex-col border-r border-white/[0.06] px-10 pb-9 text-stone-300 min-[1100px]:px-12"
      style={{ background: FOREST, paddingTop: TOP }}
    >
      {/* The top is left to the window's traffic lights. The feature's name sits above the
          headline, so the headline (not the name) lines up with the right side's heading. */}
      <p className="-mt-7 mb-2.5 h-[18px] text-[13px] font-semibold text-stone-400">{appName}</p>
      <p className="text-[32px] font-semibold leading-[1.04] tracking-[-0.032em] text-white min-[1100px]:text-[40px]">
        Private
        <br />
        meeting notes.
      </p>
      <div className="mt-auto flex items-center gap-2.5 pt-6">
        <EveryAppLogo className="size-[30px] rounded-[8px] shadow-[0_0_0_0.5px_rgb(255_255_255/0.16)]" />
        <span className="leading-tight">
          <span className="block text-[13px] font-semibold text-stone-300">Every App</span>
          <span className="block text-[12px] text-stone-500">More apps soon.</span>
        </span>
      </div>
    </aside>
  );
}

/* Pieces -------------------------------------------------------------------------- */

function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="o-mac-ob-error">
      <WarningCircleIcon aria-hidden />
      {children}
    </p>
  );
}

/** A setup command: one line that scrolls, with a copy button. */
function Command({
  id,
  text,
  copied,
  onCopy,
}: {
  id: SetupCommandId;
  text: string;
  copied?: boolean;
  onCopy?: (id: SetupCommandId) => void;
}) {
  return (
    <div className="o-mac-ob-cmd">
      <code data-selectable>
        <span className="o-mac-ob-prompt">$ </span>
        {text}
      </code>
      {onCopy && (
        <button
          type="button"
          aria-label={copied ? "Copied" : `Copy ${text}`}
          onClick={() => onCopy(id)}
          className="o-mac-ob-copy"
          data-copied={copied || undefined}
        >
          {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        </button>
      )}
    </div>
  );
}

function LinkOut({ href, children }: { href?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="o-auth-link o-mac-ob-out"
    >
      {children}
      <ArrowUpRightIcon aria-hidden />
    </a>
  );
}

/* Connect your Gateway ------------------------------------------------------------------ */

function Connect({
  appName,
  address = "",
  onAddressChange,
  onConnect,
  connecting,
  error,
  onSubmitToken,
  defaultShowToken,
  setupCommands,
  onCopyCommand,
  copiedCommand,
  guideUrl,
  defaultShowSetup,
  optionalGateway,
  onNotNow,
  signInAgain,
}: OnboardingScreenProps) {
  const [showToken, setShowToken] = useState(defaultShowToken ?? false);
  const [showSetup, setShowSetup] = useState(defaultShowSetup ?? false);
  const [token, setToken] = useState("");
  const setup = useRef<HTMLElement>(null);
  const openedSetup = useRef(false);
  // Opening "No Gateway yet?" grows the page past the window: bring the whole section into view.
  useEffect(() => {
    if (!showSetup || !openedSetup.current) return;
    setup.current?.scrollIntoView?.({ block: "nearest" });
  }, [showSetup]);
  // The field shows "https://" itself; a pasted https:// is dropped. Plain http (local
  // development) is kept as typed and the prefix hides.
  const plainHttp = address.startsWith("http://");
  const steps: { id: SetupCommandId; title: string }[] = [
    { id: "cli", title: "Install the Every App CLI" },
    { id: "gateway", title: "Set up your Gateway" },
    { id: "scribe", title: `Add ${appName} to it` },
  ];
  return (
    <>
      <h1 className={H2}>{signInAgain ? "Sign in to your Gateway again" : optionalGateway ? "Connect a Gateway" : "Connect your Gateway"}</h1>
      <p className={LEAD}>
        {optionalGateway && !signInAgain
          ? "Share meetings with your team, see your calendar, and have notes written for you. Enter the address you sign in to Every App with."
          : "The address you sign in to Every App with."}
      </p>
      <form
        className="o-mac-ob-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (address.trim() && !connecting) onConnect?.();
        }}
      >
        <div className="o-mac-ob-row">
          <div className="o-field o-mac-ob-addr" data-invalid={error ? true : undefined}>
            {!plainHttp && <span className="o-mac-ob-scheme">https://</span>}
            <input
              id="gateway-address"
              aria-label="Your Gateway address"
              data-slot="gateway-address-input"
              type="text"
              inputMode="url"
              autoComplete="url"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="apps.yourcompany.com"
              value={address}
              disabled={!!connecting}
              onChange={(event) => onAddressChange?.(event.target.value.replace(/^https:\/\//i, ""))}
            />
          </div>
          <Button type="submit" disabled={!address.trim()} pending={connecting === "checking"}>
            {connecting === "checking" ? "Checking" : "Continue"}
          </Button>
        </div>
        {error && <ErrorLine>{error}</ErrorLine>}
      </form>
      {optionalGateway && (
        <p className="o-mac-ob-small">
          {signInAgain
            ? "Your Gateway's meetings are there when you sign in. Without it, you see the meetings kept on this Mac."
            : "The meetings already on this Mac stay on this Mac. While a Gateway is connected you see the Gateway's meetings; sign out of it and these are back."}
        </p>
      )}

      {setupCommands && !signInAgain && (
        <section ref={setup} className="o-mac-ob-setup">
          <button
            type="button"
            aria-expanded={showSetup}
            onClick={() => {
              openedSetup.current = !showSetup;
              setShowSetup(!showSetup);
            }}
            className="o-ob-disclosure o-mac-ob-disclosure"
            data-panel-open={showSetup || undefined}
          >
            <b>No Gateway yet?</b> Set one up in about{" "}
            {/* The caret stays with the last words when the line wraps. */}
            <span className="o-mac-ob-nowrap">
              15 minutes
              <CaretDownIcon aria-hidden />
            </span>
          </button>
          {showSetup && (
            <div className="o-mac-ob-steps">
              <p className="o-mac-ob-small">
                Every App runs in your Cloudflare account, so you can share meeting notes with participants and your
                team. You need a Cloudflare Workers Paid plan ($5 a month) and a domain on Cloudflare.
              </p>
              <ol>
                {steps.map((s, i) => (
                  <li key={s.id}>
                    <p className="o-mac-ob-step">
                      <span className="o-mac-ob-num">{i + 1}.</span>
                      {s.title}
                    </p>
                    <Command id={s.id} text={setupCommands[s.id]} copied={copiedCommand === s.id} onCopy={onCopyCommand} />
                  </li>
                ))}
              </ol>
              <p className="o-mac-ob-small">
                Then enter its address above.{guideUrl && " "}
                {guideUrl && <LinkOut href={guideUrl}>Full guide</LinkOut>}
              </p>
            </div>
          )}
        </section>
      )}

      {/* Signing in with a token is for a local `everyapp dev` (Cloudflare Access refuses
          tokens on a real Gateway's app hosts), so it's offered only for a plain http:// address. */}
      {onSubmitToken && plainHttp && (
        <div className="o-mac-ob-token">
          <button
            type="button"
            aria-expanded={showToken}
            onClick={() => setShowToken(!showToken)}
            className="o-ob-disclosure o-mac-ob-disclosure"
            data-panel-open={showToken || undefined}
          >
            Paste a token instead
            <CaretDownIcon aria-hidden />
          </button>
          {showToken && (
            <form
              className="o-mac-ob-row"
              onSubmit={(event) => {
                event.preventDefault();
                if (token.trim()) onSubmitToken(token.trim());
              }}
            >
              <input
                data-slot="token-input"
                aria-label="Access token"
                type="password"
                autoComplete="off"
                placeholder="Access token"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                className="o-input o-mac-ob-grow"
              />
              <Button variant="outline" type="submit" disabled={!token.trim() || !address.trim()}>
                Continue
              </Button>
            </form>
          )}
        </div>
      )}
      {onNotNow && <NotNow onNotNow={onNotNow} label={signInAgain ? USE_THIS_MAC : undefined} />}
    </>
  );
}

/** What "Not now" reads where it gives up a Gateway that was connected (`signInAgain`). */
const USE_THIS_MAC = "Use this Mac without a Gateway";

/** The way back to the app from the optional Gateway steps. */
function NotNow({ onNotNow, label = "Not now" }: { onNotNow: () => void; label?: string }) {
  return (
    <div className="o-mac-ob-foot">
      <button type="button" onClick={onNotNow} className="o-auth-link o-auth-link-quiet">
        {label}
      </button>
    </div>
  );
}

function Browser({ address, onCancelConnect, error }: OnboardingScreenProps) {
  return (
    <>
      <h1 className={H2}>Finish in your browser</h1>
      <p className={LEAD}>
        Sign in to {address || "your Gateway"} if it asks, then select{" "}
        <b>Allow</b>. You'll come straight back here.
      </p>
      {error && <ErrorLine>{error}</ErrorLine>}
      {onCancelConnect && (
        <Button variant="outline" className="o-mac-ob-act" onClick={onCancelConnect}>
          Cancel
        </Button>
      )}
    </>
  );
}

/* Permissions --------------------------------------------------------------------------- */

const permissionKinds: { kind: PermissionKind; optional?: boolean }[] = [
  { kind: "mic" },
  { kind: "systemAudio" },
  { kind: "notifications", optional: true },
];

/** What a row shows: system audio that was asked for but can't be confirmed is "asked". */
type RowStatus = PermissionStatus | "asked";

function rowStatus(kind: PermissionKind, permissions: Permissions | undefined, systemAudioAsked: boolean): RowStatus {
  const status = permissions?.[kind] ?? "undetermined";
  if (kind === "systemAudio" && systemAudioAsked && (status === "unknown" || status === "undetermined")) return "asked";
  return status;
}

function Grant({
  appName,
  permissions,
  systemAudioAsked = false,
  onGrant,
  onContinue,
  onLater,
  optionalGateway,
  signInAgain,
}: OnboardingScreenProps) {
  const statuses = Object.fromEntries(
    permissionKinds.map((r) => [r.kind, rowStatus(r.kind, permissions, systemAudioAsked)]),
  ) as Record<PermissionKind, RowStatus>;
  const next = permissionKinds.find((r) => statuses[r.kind] === "undetermined" || statuses[r.kind] === "unknown")?.kind;
  const ready = statuses.mic === "granted" && (statuses.systemAudio === "granted" || statuses.systemAudio === "asked");
  return (
    <>
      <h1 className={H2}>Let {appName} listen</h1>
      <ul className="o-mac-ob-perms">
        {permissionKinds.map((row) => {
          const status = statuses[row.kind];
          const info = permissionInfo[row.kind];
          const detail = permissionDetail(row.kind, !!optionalGateway && !signInAgain);
          return (
            <li key={row.kind} className="o-mac-ob-perm" data-granted={status === "granted" || undefined}>
              <info.icon aria-hidden className="o-mac-ob-perm-ic" />
              <span className="o-mac-ob-perm-text">
                <span className="o-mac-ob-perm-title">
                  {info.title}
                  {row.optional && <span className="o-mac-ob-quiet"> · recommended</span>}
                </span>
                {detail && <span className="o-mac-ob-perm-desc">{detail}</span>}
              </span>
              <PermissionAction status={status} isNext={!ready && row.kind === next} onGrant={() => onGrant?.(row.kind)} />
            </li>
          );
        })}
      </ul>
      <div className="o-mac-ob-foot">
        {/* One primary: the next Allow until the required ones are asked, then Continue. */}
        <Button variant={ready ? "default" : "outline"} disabled={!ready} onClick={onContinue}>
          Continue
        </Button>
        {!ready && (
          <button
            type="button"
            onClick={onLater ?? onContinue}
            className="o-auth-link o-auth-link-quiet"
          >
            Set up later in Settings
          </button>
        )}
      </div>
    </>
  );
}

function PermissionAction({ status, isNext, onGrant }: { status: RowStatus; isNext: boolean; onGrant: () => void }) {
  if (status === "granted") {
    return (
      <span className="o-mac-ob-allowed">
        <CheckIcon aria-hidden /> Allowed
      </span>
    );
  }
  // macOS can't report the system-audio grant: it was asked for, which is as far as we know.
  if (status === "asked") {
    return <span className="o-mac-ob-quiet o-mac-ob-state">Asked</span>;
  }
  if (status === "denied") {
    return (
      <span className="o-mac-ob-state o-mac-ob-blocked">
        <span>Blocked</span>
        <Button size="sm" variant="outline" onClick={onGrant}>
          Open System Settings
        </Button>
      </span>
    );
  }
  return (
    <Button size="sm" variant={isNext ? "default" : "outline"} className="o-mac-ob-state" onClick={onGrant}>
      Allow
    </Button>
  );
}

/* One more thing, only when needed: the Gateway hasn't got the app yet -------------------- */

function AddApp({
  appName,
  gatewayHost,
  setupCommands,
  onCopyCommand,
  copiedCommand,
  onCheckAgain,
  checking,
  error,
  guideUrl,
  onNotNow,
  signInAgain,
}: OnboardingScreenProps) {
  return (
    <>
      <h1 className={H2}>Add {appName} to your Gateway</h1>
      <p className={LEAD}>
        {gatewayHost ?? "Your Gateway"} is connected, but {appName} isn't on it yet. Install it there so your
        transcripts stay in your own cloud, ready to share with your team and the people in the meeting.
      </p>
      {setupCommands && (
        <>
          <p className="o-mac-ob-step o-mac-ob-gap">Run this where you set up the Gateway</p>
          <Command id="scribe" text={setupCommands.scribe} copied={copiedCommand === "scribe"} onCopy={onCopyCommand} />
        </>
      )}
      <p className="o-mac-ob-small">
        Didn't set it up? Send this to whoever runs your Gateway.
        {guideUrl && " "}
        {guideUrl && <LinkOut href={guideUrl}>Guide</LinkOut>}
      </p>
      {error && <ErrorLine>{error}</ErrorLine>}
      <Button className="o-mac-ob-act" onClick={onCheckAgain} pending={checking}>
        {checking ? (
          "Checking your Gateway"
        ) : (
          <>
            <ArrowClockwiseIcon aria-hidden /> I've installed it
          </>
        )}
      </Button>
      {onNotNow && <NotNow onNotNow={onNotNow} label={signInAgain ? USE_THIS_MAC : undefined} />}
    </>
  );
}
