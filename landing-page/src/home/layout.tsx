import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTheme } from "fumadocs-ui/provider/base";
import { ArrowRight, ArrowUpRight, Menu, Moon, Sun, X } from "lucide-react";
import { EVERY_APP_REPO } from "../lib/openscribe-data";
import type { HomeApp } from "./apps";
import { HomeDialog, type DialogRequest } from "./dialog";

// Keep real links for sharing, opening a new tab and browsing without JS.
export function intercept(event: MouseEvent<HTMLAnchorElement>) {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return false;
  event.preventDefault();
  return true;
}
export type Open = (dialog: DialogRequest) => void;

function Brand() {
  return (
    <a href="/" className="wordmark" aria-label="EveryApp home">
      <img src="/home/everyapp.svg" width={20} height={28} alt="" />
      EveryApp
    </a>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const next = resolvedTheme === "dark" ? "light" : "dark";
  return (
    <button
      className="theme-toggle"
      type="button"
      onClick={() => setTheme(next)}
    >
      <span className="to-dark" title="Switch to dark mode">
        <Moon size={19} strokeWidth={1.7} aria-hidden="true" />
        <span className="sr-only">Switch to dark mode</span>
      </span>
      <span className="to-light" title="Switch to light mode">
        <Sun size={20} strokeWidth={1.7} aria-hidden="true" />
        <span className="sr-only">Switch to light mode</span>
      </span>
    </button>
  );
}

export function GatewayLink({
  open,
  app,
  placement,
}: {
  open: Open;
  app?: HomeApp;
  placement?: "header" | "hero";
}) {
  return (
    <a
      className={
        placement === "header"
          ? "outline-button start"
          : placement === "hero"
            ? "outline-button"
            : "solid gateway-link"
      }
      href="/docs/quickstart"
      aria-haspopup="dialog"
      onClick={(event) => {
        if (intercept(event))
          open({
            screen: "setup",
            app,
            source: placement ?? (app ? "listing" : "footer"),
          });
      }}
    >
      {placement === "header"
        ? "Set up"
        : app
          ? "Set up your Gateway"
          : "Set up EveryApp"}
      {placement !== "hero" && <ArrowRight size={16} aria-hidden="true" />}
    </a>
  );
}

function Header({ open }: { open: Open }) {
  const [menu, setMenu] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!menu) return;
    function outside(event: Event) {
      if (!header.current?.contains(event.target as Node)) setMenu(false);
    }
    function close(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenu(false);
        toggle.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", close);
    };
  }, [menu]);
  return (
    <header ref={header} className="site-head">
      <div className="frame">
        <Brand />
        <div className="head-actions">
          <button
            type="button"
            ref={toggle}
            className="menu-trigger"
            aria-label={menu ? "Close menu" : "Open menu"}
            aria-controls="ea-main-nav"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            {menu ? <X size={22} /> : <Menu size={22} />}
          </button>
          <nav
            id="ea-main-nav"
            aria-label="Main navigation"
            data-open={menu}
            onClick={() => setMenu(false)}
          >
            <a href="/explore">Apps</a>
            <a href="/docs/create-an-app">Build your own</a>
            <a href="/docs/how-it-works">How it works</a>
            <a href="/docs">Docs</a>
          </nav>
          <a
            className="head-github"
            href={EVERY_APP_REPO.url}
            target="_blank"
            rel="noreferrer"
            aria-label="EveryApp on GitHub"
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
            <span>GitHub</span>
          </a>
          <GatewayLink
            placement="header"
            open={(request) => {
              setMenu(false);
              open(request);
            }}
          />
        </div>
      </div>
    </header>
  );
}

export function PublicLayout({
  children,
  updates,
}: {
  children: ReactNode | ((open: Open) => ReactNode);
  updates?: ReactNode;
}) {
  const [request, open] = useState<DialogRequest | null>(null);
  return (
    <div className="ea-front">
      <Header open={open} />
      <main>{typeof children === "function" ? children(open) : children}</main>
      <footer className="site-foot frame">
        {updates}
        <div className="footer-links">
          <div>
            <Brand />
            <a
              className="yc-credit"
              href="https://www.ycombinator.com/companies/everyapp"
              target="_blank"
              rel="noreferrer"
            >
              Backed by Y Combinator{" "}
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </div>
          <nav aria-label="Further reading">
            <a href="/explore">Explore</a>
            <a href="/openscribe">Mac app</a>
            <a href="/docs">Docs</a>
            <a href="/blogs">Blog</a>
            <a href={EVERY_APP_REPO.url} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <a
              href="https://discord.gg/c9uGs3cFXr"
              target="_blank"
              rel="noreferrer"
            >
              Discord
            </a>
            <a href="/privacy">Privacy</a>
            <ThemeToggle />
          </nav>
        </div>
      </footer>
      {request && <HomeDialog request={request} dismiss={() => open(null)} />}
    </div>
  );
}
