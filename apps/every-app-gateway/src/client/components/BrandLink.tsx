import { Link } from "@tanstack/react-router";
import { cn } from "cn";

/**
 * The Every App lockup, the mark and the name, with no link: for the pages
 * outside the app shell (sign-in, password reset, invitations, the 404),
 * where home is behind a sign-in. It takes OpenSEO's wordmark's place and
 * size: `o-brand` sets its height (24px above a card, 16px in the sidebar).
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span className={cn("o-gw-lockup", className)}>
      <img src="/android-chrome-192x192.png" alt="" />
      EveryApp
    </span>
  );
}

/** The Every App lockup, linking home. */
export function BrandLink({
  className,
  onClick,
}: {
  className?: string;
  onClick?: () => void;
}) {
  return (
    <Link to="/" onClick={onClick} className={className}>
      <BrandMark />
    </Link>
  );
}
