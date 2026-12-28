import { track, type CopyDetails } from "@/lib/analytics";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

// The numbered setup steps on an app's own page (/openhawk, /openscribe).
export function CopyCommand({
  command,
  details,
}: {
  command: string;
  // Left out for a command that isn't an install step we count.
  details?: CopyDetails;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      if (details) track("prompt_or_command_copied", details);
      setCopied(true);
    } catch {
      // The command is on the page to select by hand.
    }
  };

  return (
    <div className="mt-3 flex items-center gap-2 rounded-md border border-(--line) bg-(--surface) py-1.5 pr-1.5 pl-4">
      <code className="min-w-0 flex-1 py-1.5 font-mono text-sm break-words text-(--ink)">
        {command}
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? "Copied" : `Copy: ${command}`}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded text-(--body) transition-colors hover:bg-(--soft) hover:text-(--ink)"
      >
        {copied ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex gap-5">
      <span
        aria-hidden="true"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-(--rule) text-sm text-(--body)"
      >
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-lg font-medium text-(--ink)">{title}</h3>
        <div className="mt-1.5 text-base leading-relaxed text-(--body)">
          {children}
        </div>
      </div>
    </li>
  );
}
