import { track } from "@/lib/analytics";
import type { ReactNode } from "react";
import { ArrowRight, ArrowUpRight, ChevronDown, Star } from "lucide-react";
import { url } from "../explore/catalog";
import { EVERY_APP_REPO, OPEN_SEO_REPO } from "../lib/openscribe-data";
import { initialApps, type HomeApp, type Starter } from "./apps";
import { GatewayLink, PublicLayout, type Open } from "./layout";
import { BuildExamples } from "./build";
import { GatewayDiagram } from "./gateway";
import { Print } from "./print";

function Intro({ open }: { open: Open }) {
  const { url: repoUrl, stars, label } = OPEN_SEO_REPO;
  return (
    <div className="intro frame">
      <div>
        <h1>
          Every app your <span>agents need</span>
        </h1>
        <p className="intro-lead">
          Run open source apps in your private cloud or build your own. Connect
          your agent once to use them all.
        </p>
        <div className="intro-actions">
          <a
            className="solid"
            href="https://demo.everyapp.com/"
            onClick={() => track("demo_clicked")}
          >
            Try the demo <ArrowUpRight size={17} aria-hidden="true" />
          </a>
          <GatewayLink open={open} placement="hero" />
        </div>
      </div>
      <div className="intro-art">
        <div className="intro-landscape" aria-hidden="true" />
        <div className="maker-proof">
          <span>From the team behind</span>
          <div className="maker-links">
            <a
              className="makers"
              href="https://openseo.so"
              target="_blank"
              rel="noreferrer"
            >
              <img
                alt="OpenSEO"
                src="/home/openseo.webp"
                width={96}
                height={18}
              />
            </a>
            <a
              className="repo-stars"
              href={repoUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`${label} GitHub stars for OpenSEO`}
              title={`OpenSEO on GitHub, ${stars.toLocaleString("en-US")} stars`}
            >
              <span>
                <Star
                  size={14}
                  strokeWidth={1.6}
                  fill="currentColor"
                  aria-hidden="true"
                />
                {label}
              </span>
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

function GetStarted({ open }: { open: Open }) {
  return (
    <section className="get-started frame">
      <h2>Ready to get started?</h2>
      <GatewayLink open={open} />
      <a
        className="open-source"
        href={EVERY_APP_REPO.url}
        target="_blank"
        rel="noreferrer"
      >
        EveryApp is 100% open source
        <ArrowUpRight size={18} aria-hidden="true" />
      </a>
    </section>
  );
}

function CardContent({
  art,
  name,
  line,
}: {
  art?: Starter["id"] | "build";
  name: string;
  line: string;
}) {
  return (
    <>
      <span className="paper">
        <Print id={art} />
      </span>
      <span className="app-caption">
        <span className="app-name">{name}</span>
        <span className="app-description">{line}</span>
      </span>
    </>
  );
}

function Directory({ apps }: { apps: HomeApp[] }) {
  if (!apps.length) return null;
  return (
    <section id="apps" className="directory frame" aria-labelledby="apps-title">
      <div className="directory-heading">
        <h2 className="section-tag" id="apps-title">
          Apps by EveryApp
        </h2>
        <a
          className="text-link"
          href="/explore"
          aria-label="View all apps and skills"
        >
          View all <ArrowRight size={16} aria-hidden="true" />
        </a>
      </div>
      <div className="directory-grid">
        {apps.map(({ item, starter }) => (
          <a
            href={url(item)}
            className="app-card"
            key={item.repo}
            id={starter?.id === "scribe" ? "desktop" : undefined}
          >
            <CardContent
              art={starter?.id}
              name={item.name}
              line={starter?.line ?? item.description}
            />
          </a>
        ))}
        <a className="app-card build-card" href="#build">
          <CardContent
            art="build"
            name="Make your own"
            line="Turn a daily task into an app your team can use"
          />
        </a>
      </div>
    </section>
  );
}

function TechnicalDetails() {
  return (
    <section className="technical frame" aria-labelledby="technical-title">
      <div className="technical-intro">
        <h2 id="technical-title">For our fellow nerds</h2>
        <p>
          Here are some of the things which we do to make building with agents
          easier.
        </p>
        <GatewayDiagram />
      </div>
      <div className="technical-details">
        <div>
          <h3>Scales from zero to infinity</h3>
          <p>
            Each app runs on Cloudflare Workers in your account. It uses no
            compute while it’s idle and scales automatically when traffic picks
            up.
          </p>
        </div>
        <div>
          <h3>Secure by default</h3>
          <p>
            The Gateway checks who can open each app. It makes API calls for
            your apps, so you can share access to a service without sharing its
            keys.
          </p>
        </div>
        <div>
          <h3>One stack for every app</h3>
          <p>
            Your AI agent starts with a shared UI library. It can use D1 for
            records, R2 for files and KV for quick lookups.
          </p>
        </div>
        <a className="text-link" href="/docs/how-it-works">
          Read how EveryApp works <ArrowRight size={16} />
        </a>
      </div>
    </section>
  );
}

function Questions() {
  const sections: [string, ReactNode][] = [
    [
      "How does EveryApp work?",
      <>
        Set up one workspace for your business. Install the apps you need,
        invite your team and decide who can open each app. Everyone signs in at
        the same address. <a href="/docs/how-it-works">How it works</a>
      </>,
    ],
    [
      "Can I change an existing app?",
      <>
        Yes. The code is yours. Ask your AI coding assistant or a developer to
        change your version of an app. Try the change before you share it with
        your team. <a href="/docs/create-an-app">Read the guide</a>
      </>,
    ],
    [
      "What does it cost?",
      <>
        EveryApp is free and open source. There’s no charge per person. Hosting
        starts at $5 a month and you’ll need a domain. Some services, like
        transcription and search data, cost extra.{" "}
        <a href="/docs/how-it-works#what-it-costs">See all costs</a>
      </>,
    ],
    [
      "Where does our data live?",
      <>
        Your team’s apps and their data live in your own account. You choose
        which people and services can connect to them.{" "}
        <a href="/docs/people">Manage access</a>
      </>,
    ],
  ];
  return (
    <section className="questions frame" id="why">
      <h2>Common questions</h2>
      <div>
        {sections.map(([q, a]) => (
          <details key={q}>
            <summary>
              {q}
              <ChevronDown size={18} aria-hidden="true" />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function HomePage({
  apps = initialApps,
  updates,
}: {
  apps?: HomeApp[];
  updates?: ReactNode;
}) {
  return (
    <PublicLayout updates={updates}>
      {(open) => (
        <>
          <Intro open={open} />
          <Directory apps={apps} />
          <BuildExamples open={open} />
          <div className="share-invite frame">
            <span>Made something useful?</span>
            <a className="text-link" href="/explore/submit">
              Share it with the community{" "}
              <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
          <TechnicalDetails />
          <Questions />
          <GetStarted open={open} />
        </>
      )}
    </PublicLayout>
  );
}
