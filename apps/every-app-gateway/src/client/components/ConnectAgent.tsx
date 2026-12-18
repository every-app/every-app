import { useEffect, useRef, useState, type ReactNode } from "react";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon as ArrowUpRight } from "@phosphor-icons/react";
import { CodeBlock } from "@/client/components/CodeBlock";
import { Seg, useLozenge } from "@/client/components/optic";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/client/components/ui/dialog";
import { Checkbox } from "@/client/components/ui/checkbox";
import { TabsContent } from "@/client/components/ui/tabs";
import {
  CODEX,
  codexSteps,
  CONNECT_AGENT_COPY,
  CONNECT_AI_DOCS_URL,
  type ConnectStep,
} from "@/client/lib/connectAgentCopy";

const COPY = CONNECT_AGENT_COPY;

/**
 * The Gateway's MCP address: its own origin plus `/mcp`, one address across
 * organizations. The page is server-rendered without a window, so it is read
 * on the client only.
 */
function useMcpAddress(): string {
  const [address, setAddress] = useState("");
  useEffect(() => {
    setAddress(`${window.location.origin}/mcp`);
  }, []);
  return address;
}

/**
 * How to connect an AI client to this Gateway: a tab per client, then that
 * client's numbered steps, each command carrying this Gateway's address.
 */
export function ConnectAgentSteps({
  role,
  onNavigate,
  lastStep,
}: {
  role: string | undefined;
  /** Called when a link inside leaves for another page, to close a dialog. */
  onNavigate?: () => void;
  /** A step after every client's own: what to do once it is connected. */
  lastStep?: ConnectStep;
}) {
  const address = useMcpAddress();
  const [clientId, setClientId] = useState<string>(COPY.clients[0].id);
  const [location, setLocation] = useState<"local" | "remote">("local");
  const [saved, setSaved] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const lozenge = useRef<HTMLSpanElement>(null);
  useLozenge(list, lozenge, clientId);
  return (
    <TabsPrimitive.Root
      value={clientId}
      onValueChange={(value: string) => setClientId(value)}
      className="flex min-w-0 flex-col gap-5"
    >
      {/* Optic's segmented well, with the glass lozenge under the open
          client. It scrolls sideways on a phone instead of being cut off. */}
      <div className="o-gw-tabs mt-0!">
        <TabsPrimitive.List ref={list} className="o-seg" aria-label="AI app">
          <span ref={lozenge} className="o-lz o-thick o-cast" aria-hidden />
          {COPY.clients.map((client) => (
            <TabsPrimitive.Tab
              key={client.id}
              value={client.id}
              data-lz-on={client.id === clientId ? "" : undefined}
            >
              {client.label}
            </TabsPrimitive.Tab>
          ))}
        </TabsPrimitive.List>
      </div>
      {COPY.clients.map((client) => {
        const steps =
          client.id === "codex" && (saved || location === "remote")
            ? codexSteps(location, saved)
            : client.steps;
        return (
          <TabsContent
            key={client.id}
            value={client.id}
            className="flex flex-col gap-5"
          >
            {client.id === "codex" ? (
              <div className="flex flex-col items-start gap-3">
                <p className="font-medium">{CODEX.location}</p>
                <Seg
                  label={CODEX.location}
                  options={[
                    { value: "local", label: CODEX.local },
                    { value: "remote", label: CODEX.remote },
                  ]}
                  value={location}
                  onChange={setLocation}
                />
                <label className="flex cursor-pointer items-center gap-2">
                  <Checkbox checked={saved} onCheckedChange={setSaved} />
                  {CODEX.saved}
                </label>
              </div>
            ) : null}
            <ol className="o-ws-steps">
              {[...steps, ...(lastStep ? [lastStep] : [])].map(
                (step: ConnectStep) => (
                  <li key={step.text}>
                    <div className="o-ws-step">
                      <p className="o-ws-step-title">{step.text}</p>
                      {step.code && address ? (
                        <CodeBlock code={step.code(address)} />
                      ) : null}
                      {step.detail ? (
                        <p className="wrap-anywhere">
                          {typeof step.detail === "function"
                            ? step.detail(address)
                            : step.detail}
                        </p>
                      ) : null}
                    </div>
                  </li>
                ),
              )}
            </ol>
            {client.id === "other" && role ? (
              <TokenNote role={role} onNavigate={onNavigate} />
            ) : null}
          </TabsContent>
        );
      })}
    </TabsPrimitive.Root>
  );
}

/**
 * Where a token comes from, for tools that can't sign in: owners and admins
 * go to Tokens; members cannot open /admin, so they are told to ask.
 */
function TokenNote({
  role,
  onNavigate,
}: {
  role: string;
  onNavigate?: () => void;
}) {
  if (role !== "owner" && role !== "admin") {
    return <p className="text-(--o-ink-2)">{COPY.token.member}</p>;
  }
  return (
    <p className="text-(--o-ink-2)">
      {COPY.token.manager}{" "}
      <Link
        to="/admin/tokens"
        onClick={onNavigate}
        className="underline underline-offset-4 hover:text-foreground"
      >
        {COPY.token.managerLink}
      </Link>
    </p>
  );
}

/** The docs page on connecting, in a new tab. */
export function ConnectAgentDocsLink() {
  return (
    <a
      href={CONNECT_AI_DOCS_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-(--o-ink-2) underline underline-offset-4 hover:text-(--o-ink)"
    >
      {COPY.docsLink}
      <span className="sr-only"> (opens in a new tab)</span>
      <ArrowUpRight className="size-3.5" aria-hidden />
    </a>
  );
}

/**
 * The "Connect your agent" dialog, behind Your connections → Connect an
 * agent: the steps, then where to see or revoke connections and the docs. An
 * MCP app's dialog is this one with its own title and last step
 * (McpAppDialog). Render it only while it is open.
 */
export function ConnectAgentDialog({
  title = COPY.title,
  intro,
  lastStep,
  role,
  connectionsLink = true,
  onClose,
}: {
  title?: string;
  /** Above the steps. */
  intro?: ReactNode;
  lastStep?: ConnectStep;
  role: string | undefined;
  /** False on Your connections itself, which the link would only lead back to. */
  connectionsLink?: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {intro}
        <ConnectAgentSteps
          role={role}
          onNavigate={onClose}
          lastStep={lastStep}
        />
        <DialogFooter showCloseButton>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground sm:mr-auto sm:self-center">
            {connectionsLink ? (
              <Link
                to="/connections/agents"
                onClick={onClose}
                className="underline underline-offset-4 hover:text-foreground"
              >
                {COPY.connectionsLink}
              </Link>
            ) : null}
            <ConnectAgentDocsLink />
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
