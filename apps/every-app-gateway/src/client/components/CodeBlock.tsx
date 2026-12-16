import { CopyButton } from "@/client/components/CopyButton";

interface CodeBlockProps {
  code: string;
  /** The toast after a copy. */
  successMessage?: string;
}

/**
 * A command, token or link to copy: Optic's mono well (`o-ws-cmd`) with the
 * copy button on its centre line.
 */
export function CodeBlock({
  code,
  successMessage = "Copied to clipboard",
}: CodeBlockProps) {
  return (
    <div className="o-ws-cmd">
      {/* A command wraps at its spaces; only a lone over-long token (a link,
          a token) breaks inside, and a setting name is never split. */}
      <pre className="o-gw-wrap">
        <code>{code}</code>
      </pre>
      <CopyButton
        value={code}
        successMessage={successMessage}
        label="Copy to clipboard"
        variant="ghost"
        size="icon-sm"
      />
    </div>
  );
}
