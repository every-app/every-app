import { Link } from "@tanstack/react-router";
import {
  AuthCard,
  AuthPageShell,
  authSubmitClassName,
} from "@/client/components/auth/AuthPageShell";
import { Button } from "@/client/components/ui/button";

/**
 * The 404 page: OpenSEO's, in the account pages' frame (it renders outside
 * the app shell), with one way home.
 */
export function NotFound() {
  return (
    <AuthPageShell>
      <AuthCard
        title="Page not found"
        description="The page you are looking for does not exist."
      >
        <Button
          variant="outline"
          className={authSubmitClassName}
          nativeButton={false}
          render={<Link to="/" />}
        >
          Go home
        </Button>
      </AuthCard>
    </AuthPageShell>
  );
}
