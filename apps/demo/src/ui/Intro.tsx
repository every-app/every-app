import { track } from "../usage";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ArrowRightIcon,
  ArrowsLeftRightIcon,
  PlugsConnectedIcon,
  ShieldCheckIcon,
  CodeIcon,
  DatabaseIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  CreditCardIcon,
} from "@phosphor-icons/react";
import { Btn } from "@/client/components/optic";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/client/components/ui/dialog";
import { products, standardApps } from "../data/model";
import { AppIcon } from "./AppIcon";
import cloudflare from "./cloudflare.svg";
import { go } from "../nav";
import { change } from "../store";
import { QuickStartLink } from "./Onboarding";

const taglines = {
  analytics: "See what brings visitors to openseo.so",
  seo: "Check backlinks in self-hosted OpenSEO",
  mail: "Reply to editors about links",
  crm: "Track backlink outreach and follow-ups",
  scribe: "Look up what we agreed in a meeting",
};

const steps = [
  {
    label: "Apps",
    title: "How we use EveryApp for OpenSEO",
    rows: standardApps.map((id) => ({
      icon: <AppIcon id={id} size={26} />,
      title: products[id].name,
      detail: taglines[id],
    })),
  },
  {
    label: "Build",
    Content: Build,
    title: "Build tools with your agent",
    body: "EveryApp standardizes how you build apps so you can focus on solving your team’s problems.",
  },
  {
    label: "Hosting",
    logo: cloudflare,
    title: "Runs in your own Cloudflare account",
    body: "Set up EveryApp once. Invite your team to use the open-source apps you install and the tools you build.",
    section: "What you manage",
    rows: [
      {
        icon: <UsersIcon aria-hidden size={24} weight="regular" />,
        title: "Team access",
        detail: "Sign in once for all the apps shared with you.",
      },
      {
        icon: <DatabaseIcon aria-hidden size={24} weight="regular" />,
        title: "Data",
        detail: "You own your data and can query it directly.",
      },
      {
        icon: <CreditCardIcon aria-hidden size={24} weight="regular" />,
        title: "Cost",
        detail: "Hosting starts at $5/month, plus paid services.",
      },
    ],
  },
  {
    label: "Agents",
    title: "Give your agent access to EveryApp",
    body: "Connect Claude or Codex to the EveryApp MCP Gateway once.",
    rows: [
      {
        icon: <PlugsConnectedIcon aria-hidden size={24} weight="regular" />,
        title: "Add tools",
        detail: "Connect the MCP servers for services you already use.",
      },
      {
        icon: <ShieldCheckIcon aria-hidden size={24} weight="regular" />,
        title: "Set permissions",
        detail: "Choose which apps and tools each agent can access.",
      },
      {
        icon: <ArrowsLeftRightIcon aria-hidden size={24} weight="regular" />,
        title: "Switch agents",
        detail: "Switch agents without reconnecting each tool.",
      },
    ],
  },
];

function Build() {
  return (
    <>
      <ul className="intro-options">
        <li>
          <SlidersHorizontalIcon aria-hidden size={28} weight="duotone" />
          <strong>Customize</strong>
          <span>Adapt an open-source app to fit your team.</span>
        </li>
        <li>
          <CodeIcon aria-hidden size={28} weight="duotone" />
          <strong>Build from scratch</strong>
          <span>Create an app to replace a tool you pay for.</span>
        </li>
      </ul>
      <p className="o-dialog-desc">
        EveryApp handles hosting, databases, sign-in and permissions in your
        Cloudflare account.
      </p>
    </>
  );
}

function finish(completed = false) {
  track(completed ? "intro_completed" : "intro_skipped");
  change((d) => {
    d.builderIntroSeen = true;
  });
  go("", true);
}

export function Intro() {
  const [index, setIndex] = useState(0);
  const step = steps[index];
  const last = index === steps.length - 1;
  const title = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    track("intro_step", { step: index + 1 });
    content.current?.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, [index]);
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) finish();
      }}
    >
      <DialogContent
        className="intro-page"
        size="xl"
        showCloseButton={false}
        initialFocus={title}
      >
        <header>
          <div className="intro-brand">
            <img src="/android-chrome-192x192.png" alt="" />
            EveryApp
          </div>
          <span className="intro-count" aria-live="polite">
            Step {index + 1} of {steps.length}
          </span>
        </header>
        <nav className="o-ob-steps" aria-label="Onboarding steps">
          {steps.map(({ label }, i) => (
            <button
              key={label}
              type="button"
              aria-current={i === index ? "step" : undefined}
              data-done={i < index ? "" : undefined}
              disabled={i === index}
              onClick={() => setIndex(i)}
            >
              <span className="o-ob-bar" />
              <span className="o-ob-step-label">{label}</span>
            </button>
          ))}
        </nav>
        <div className="intro-scroll" ref={content}>
          <DialogTitle ref={title} tabIndex={-1}>
            {step.logo && <img src={step.logo} alt="" width={40} height={19} />}
            {step.title}
          </DialogTitle>
          {step.body && <DialogDescription>{step.body}</DialogDescription>}
          {step.Content && <step.Content />}
          {step.section && <h2 className="intro-section">{step.section}</h2>}
          {step.rows && (
            <ul className="intro-rows">
              {step.rows.map(({ icon, title, detail }) => (
                <li className="intro-row" key={title}>
                  {icon}
                  <strong>{title}</strong>
                  <span>{detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <footer>
          {last ? (
            <QuickStartLink intro />
          ) : (
            <Btn
              variant="quiet"
              className="intro-skip"
              onClick={() => finish()}
            >
              Skip intro
            </Btn>
          )}
          <div className="intro-actions">
            {index > 0 && (
              <Btn variant="quiet" onClick={() => setIndex(index - 1)}>
                Back
              </Btn>
            )}
            <Btn
              variant="primary"
              onClick={() => (last ? finish(true) : setIndex(index + 1))}
            >
              {last ? "Open Gateway" : "Next"} <ArrowRightIcon aria-hidden />
            </Btn>
          </div>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
