import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTheme } from "fumadocs-ui/provider/base";
import { ArrowRight, ArrowUpRight, Menu, Moon, Sun, X } from "lucide-react";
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
  inHeader = false,
}: {
  open: Open;
  app?: HomeApp;
  inHeader?: boolean;
}) {
  return (
    <a
      className={inHeader ? "outline-button start" : "solid gateway-link"}
      href="/docs/quickstart"
      aria-haspopup="dialog"
      onClick={(event) => {
        if (intercept(event)) open({ screen: "setup", app });
      }}
    >
      {inHeader ? "Get started" : "Set up your Gateway"}{" "}
      <ArrowRight size={16} aria-hidden="true" />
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
    <header ref={header} className="site-head frame">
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
          <a href="/explore">Explore apps</a>
          <a href="/docs/create-an-app">Create an app</a>
          <a href="/pricing">Pricing</a>
          <a href="/docs">Docs</a>
        </nav>
        <ThemeToggle />
        <GatewayLink
          inHeader
          open={(request) => {
            setMenu(false);
            open(request);
          }}
        />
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
            <a href="/pricing">Pricing</a>
            <a href="/blogs">Blog</a>
            <a
              href="https://github.com/every-app/every-app"
              target="_blank"
              rel="noreferrer"
            >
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
          </nav>
        </div>
      </footer>
      {request && <HomeDialog request={request} dismiss={() => open(null)} />}
    </div>
  );
}
