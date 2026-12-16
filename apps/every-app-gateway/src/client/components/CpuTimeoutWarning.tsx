import {
  CheckCircleIcon as CheckCircle,
  WarningIcon as AlertTriangle,
  XCircleIcon as XCircle,
} from "@phosphor-icons/react";
import { StatusScreen } from "@/client/components/StatusScreen";
import { Button } from "@/client/components/ui/button";

interface CpuTimeoutWarningProps {
  attemptCount: number;
  maxRetries: number;
  hasExhaustedRetries: boolean;
  secondsUntilRetry: number;
  isSuccess?: boolean;
  onContinue?: () => void;
}

/**
 * The page while a sign-in, sign-up or claim is retried after a Cloudflare
 * Worker CPU timeout (hashing a password can exceed the free plan's limit),
 * and what follows: a way on once it worked, or the fix once it didn't.
 */
export function CpuTimeoutWarning({
  attemptCount,
  maxRetries,
  hasExhaustedRetries,
  secondsUntilRetry,
  isSuccess,
  onContinue,
}: CpuTimeoutWarningProps) {
  if (isSuccess) {
    return (
      <StatusScreen
        logo
        title={
          <>
            <CheckCircle aria-hidden className="text-(--o-good)!" />
            You're signed in
          </>
        }
        actions={
          onContinue ? <Button onClick={onContinue}>Continue</Button> : null
        }
      />
    );
  }
  if (hasExhaustedRetries) {
    return (
      <StatusScreen
        logo
        title={
          <>
            <XCircle aria-hidden />
            Still timing out after {maxRetries} tries
          </>
        }
        description="Wait a few minutes and try again. The gateway's owner can stop this by upgrading the Cloudflare plan ($5/month) and redeploying."
      />
    );
  }
  return (
    <StatusScreen
      logo
      pending
      title={
        <>
          <AlertTriangle aria-hidden className="text-(--o-warn)!" />
          {secondsUntilRetry > 0
            ? `Retrying in ${secondsUntilRetry}s (${attemptCount} of ${maxRetries})`
            : `Retrying (${attemptCount} of ${maxRetries})`}
        </>
      }
    />
  );
}
