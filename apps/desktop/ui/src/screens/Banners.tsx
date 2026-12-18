import { KeyIcon, WifiSlashIcon } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { Button } from "../components/ui/button";

function Strip({
  tone,
  icon,
  children,
  action,
}: {
  tone: "quiet" | "attention";
  icon: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role="status"
      data-tone={tone}
      className="animate-in fade-in-0 o-mac-banner"
    >
      <span className="o-mac-banner-text">
        {icon}
        <span className="min-w-0">{children}</span>
      </span>
      {action}
    </div>
  );
}

/** Main can't reach Scribe: recording and the notepad keep going; saves catch up later. */
export function OfflineBanner() {
  return (
    <Strip tone="quiet" icon={<WifiSlashIcon aria-hidden />}>
      Offline. Recording continues, and notes sync when you're back.
    </Strip>
  );
}

export type SignInAgainProps =
  | {
      /** Every App sign-in again (an OAuth sign-in expired). */
      kind: "oauth";
      signingIn: boolean;
      error?: string;
      onSignIn: () => void;
      onCancel?: () => void;
    }
  | {
      /** The gateway turned a token away: only Every App's sign-in gets through. */
      kind: "everyApp";
      signingIn: boolean;
      error?: string;
      onSignIn: () => void;
      onCancel?: () => void;
    }
  | {
      /** A pasted token stopped working: paste a new one. */
      kind: "token";
      error?: string;
      onSubmitToken: (token: string) => void;
    };

/**
 * The sign-in ran out. Nothing is taken away: the page, the notepad and a recording in
 * progress stay; this asks to sign in again, in place.
 */
export function SignInAgainBanner(props: SignInAgainProps) {
  const [token, setToken] = useState("");
  const icon = <KeyIcon aria-hidden />;
  const message =
    props.kind === "everyApp"
      ? "This workspace needs Sign in with Every App. Your notes and any recording stay as they are."
      : props.kind === "token"
        ? "Your access token stopped working. Paste a new one; your notes and any recording stay as they are."
        : "Your sign-in expired. Your notes and any recording stay as they are.";
  const action =
    props.kind === "token" ? (
      <form
        className="o-mac-banner-actions"
        onSubmit={(event) => {
          event.preventDefault();
          if (token.trim()) props.onSubmitToken(token.trim());
        }}
      >
        <input
          data-slot="token-input"
          aria-label="New access token"
          type="password"
          autoComplete="off"
          placeholder="Access token"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          className="o-input o-mac-token-input"
        />
        <Button size="sm" variant="outline" type="submit" disabled={!token.trim()}>
          Sign in
        </Button>
      </form>
    ) : (
      <span className="o-mac-banner-actions">
        {props.signingIn && props.onCancel && (
          <Button size="sm" variant="ghost" onClick={props.onCancel}>
            Cancel
          </Button>
        )}
        {/* Outline: the strip's tone carries the warning, and the page keeps its one primary. */}
        <Button size="sm" variant="outline" onClick={props.onSignIn} pending={props.signingIn}>
          {props.signingIn
            ? "Waiting for your browser…"
            : props.kind === "everyApp"
              ? "Sign in with Every App"
              : "Sign in again"}
        </Button>
      </span>
    );
  return (
    <Strip tone="attention" icon={icon} action={action}>
      {message}
      {props.error && (
        <span className="o-mac-banner-error">{props.error}</span>
      )}
    </Strip>
  );
}
