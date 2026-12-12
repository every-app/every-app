import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUpRight,
  Pause,
  Play,
  Plus,
  Star,
} from "lucide-react";
import { shareAppUrl, url } from "../explore/catalog";
import { EVERY_APP_REPO, OPEN_SEO_REPO } from "../lib/openscribe-data";
import { initialApps, type HomeApp, type Starter } from "./apps";
import { GatewayLink, PublicLayout, type Open } from "./layout";
import { BuildExamples } from "./build";
import { Print } from "./print";

function Intro({ open }: { open: Open }) {
  const { url: repoUrl, stars, label } = OPEN_SEO_REPO;
  return (
    <div className="intro frame">
      <h1>
        Every app your <span>business needs</span>
      </h1>
      <p className="intro-lead">
        Run all your apps in one private workspace. Start with ours or build
        your own with AI.
      </p>
      <GatewayLink open={open} />
      <div className="maker-proof">
        <span>From the makers of</span>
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
      <a
        className="open-source"
        href={EVERY_APP_REPO.url}
        target="_blank"
        rel="noreferrer"
      >
        <svg
          width="19"
          height="21"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57L9 21.07c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.74.09-.73.09-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.31.76-1.61-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.11-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.65 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .31.2.69.82.57A12 12 0 0 0 12 .3Z" />
        </svg>
        EveryApp is 100% open source
        <ArrowUpRight size={18} aria-hidden="true" />
      </a>
    </div>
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
      <ArrowRight className="open-arrow" size={19} strokeWidth={1.7} />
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
      <a
        className="scroll-hint"
        href="#build"
        aria-label="Scroll to custom app examples"
      >
        <ArrowDown size={21} strokeWidth={1.7} aria-hidden="true" />
      </a>
    </section>
  );
}

function GatewayDiagram() {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video || window.matchMedia("(prefers-reduced-motion: reduce)").matches)
      return;
    // Only fetch the loop once the visitor reaches the technical section.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        video.play().catch(() => {});
      }
    });
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="gateway-diagram">
      <video
        ref={ref}
        aria-label="Your team and AI agent connect through the Gateway to private apps and tools."
        width={2304}
        height={1296}
        poster="/media/gateway-demo-poster.webp"
        preload="none"
        loop
        playsInline
        muted
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      >
        <source src="/media/gateway-demo.webm" type="video/webm" />
        <source src="/media/gateway-demo.mp4" type="video/mp4" />
      </video>
      <button
        type="button"
        aria-label={
          playing ? "Pause Gateway animation" : "Play Gateway animation"
        }
        onClick={() => {
          const video = ref.current;
          if (video?.paused) video.play().catch(() => {});
          else video?.pause();
        }}
      >
        {playing ? <Pause size={16} /> : <Play size={16} />}
      </button>
    </div>
  );
}

function TechnicalDetails() {
  return (
    <section className="technical frame" aria-labelledby="technical-title">
      <div className="technical-intro">
        <h2 id="technical-title">For the nerds</h2>
        <p>
          We want EveryApp to be simple enough for anyone to use. Here’s what
          makes that possible.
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
        <a href="/pricing">See all costs</a>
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
      <h2>Getting started</h2>
      <div>
        {sections.map(([q, a]) => (
          <details key={q}>
            <summary>
              {q}
              <Plus size={18} />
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
          <div className="home-overview">
            <Intro open={open} />
            <Directory apps={apps} />
          </div>
          <BuildExamples open={open} />
          <div className="share-invite frame">
            <span>Made something useful?</span>
            <a className="text-link" href={shareAppUrl}>
              Share it with the community{" "}
              <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
          <TechnicalDetails />
          <Questions />
        </>
      )}
    </PublicLayout>
  );
}
