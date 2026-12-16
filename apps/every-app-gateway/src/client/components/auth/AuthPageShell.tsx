import type { ReactNode } from "react";
import { cn } from "cn";
import { BrandMark } from "@/client/components/BrandLink";
import { Panel } from "@/client/components/optic/Panel";

// The auth forms' inputs: 16px text, so iOS does not zoom into them.
export const authInputClassName = "text-base md:text-base";
// The auth forms' full-width submit button: Optic's large primary.
export const authSubmitClassName = "o-lg w-full";
// Links in an auth footer or under a form, such as "Forgot password?".
export const authLinkClassName = "o-auth-link";

/**
 * The page frame for the screens outside the app shell: sign-in, sign-up,
 * password reset, invitations and setup. OpenSEO's account frame: the
 * content hangs from a fixed height near the top instead of centring, so the
 * lockup stays put from one page to the next whatever each card's height,
 * and a tall card scrolls.
 */
export function AuthPageShell({ children }: { children: ReactNode }) {
  return (
    <div className="o-area-auth flex h-[100dvh] flex-col items-center overflow-y-auto p-4">
      <div className="o-auth-shell-in flex w-full flex-col items-center">
        {children}
      </div>
    </div>
  );
}

/**
 * The Every App lockup above a flat card holding the title, helper text
 * and the form, with an optional footer (links such as "Back to sign in")
 * under the card.
 */
export function AuthCard({
  title,
  description,
  children,
  footer,
  size = "sm",
}: {
  title: ReactNode;
  /** Helper text under the title. */
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** `sm` for a sign-in form, `md` for wider content such as setup steps. */
  size?: "sm" | "md";
}) {
  return (
    <div className="o-auth-stack">
      <div className="o-brand">
        <BrandMark />
      </div>
      <Panel
        as="main"
        className={cn("o-auth-panel", size === "md" && "o-gw-auth-md")}
      >
        <div className="o-auth-card">
          <div className="o-auth-head">
            <h1 className="o-auth-title">{title}</h1>
            {description ? (
              <div className="o-auth-helper">{description}</div>
            ) : null}
          </div>
          <div className="o-auth-body">{children}</div>
        </div>
      </Panel>
      {footer ? (
        <div className="o-auth-after flex flex-col gap-1">{footer}</div>
      ) : null}
    </div>
  );
}

/**
 * What the password reset pages say on a gateway with no email sender: the
 * admin's menu has "Password reset link" for exactly this.
 */
export function NoEmailResetNotice() {
  return (
    <p className="o-auth-text">
      This gateway doesn't send email. Ask an admin for a password reset link.
    </p>
  );
}

/** The "or" rule between two ways to sign in, inside an AuthCard. */
export function AuthDivider({ children = "or" }: { children?: ReactNode }) {
  return (
    <div role="separator" className="o-auth-or">
      {children}
    </div>
  );
}
