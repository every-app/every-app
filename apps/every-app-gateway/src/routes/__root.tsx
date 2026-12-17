import { useSession } from "@/client/hooks/useSession";
import {
  Outlet,
  ClientOnly,
  createRootRoute,
  useLocation,
  useNavigate,
  Scripts,
  HeadContent,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import * as React from "react";
import appCss from "@/client/styles/app.css?url";
import { queryClient, persister, CACHE_BUSTER } from "@/client/tanstack-db";
import {
  themePreferenceInitScript,
  useResolvedTheme,
  useThemePreference,
} from "@/client/lib/theme";
import { TooltipProvider } from "@/client/components/ui/tooltip";
import { FloatingBuildStamp } from "@/client/components/BuildStamp";
import { OpticFinish } from "@/client/components/optic/OpticFinish";
import { IconContext } from "@phosphor-icons/react";
import { Toaster } from "sonner";

/** Optic's icons: Phosphor, bold, sized by their CSS. */
const ICON_DEFAULTS = { size: 24, weight: "bold" } as const;

const PUBLIC_ROUTES = [
  "/setup",
  "/sign-in",
  "/sign-up",
  "/forgot-password",
  "/reset-password",
  "/accept-invitation",
  // An account verifying its email can't sign in yet.
  "/verify-email",
  // Asks the server whether the user is signed in: it is reached by a full
  // page load straight after sign-in, before the cached session catches up.
  "/oauth/consent",
  // The same, for the page where a person allows an app to use their
  // connection to a provider.
  "/oauth/app-access",
  "/oauth/app-tools",
  // And for the page where they use an account from their Composio in an app.
  "/oauth/composio",
];

// Inner component that handles routing and session management (must be inside QueryClientProvider)
function AppRouter() {
  const navigate = useNavigate();
  const location = useLocation();
  const { data: session, isPending } = useSession();
  // Keeps data-theme in step with the OS and the account menu's pick on
  // every page, not only while the menu is open.
  useThemePreference();

  useEffect(() => {
    const isPublicRoute = PUBLIC_ROUTES.includes(location.pathname);

    if (!isPending && !session && !isPublicRoute) {
      // Preserve the current URL (path + search params) as a redirect parameter
      // Use searchStr for the raw query string (location.search is the parsed object)
      const searchStr = location.searchStr || "";
      const currentUrl = location.pathname + searchStr;
      const hasRedirect = currentUrl !== "/";
      navigate({
        to: "/sign-in",
        search: hasRedirect ? { redirect: currentUrl } : undefined,
      });
    }
  }, [session, isPending, navigate, location.pathname, location.searchStr]);

  return <Outlet />;
}

// Root component that wraps everything with the QueryClientProvider and providers
function RootComponent() {
  // Only render on client to avoid SSR issues with QueryClientProvider
  if (typeof window === "undefined") {
    return null;
  }

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        // A cached server-function answer is only the shape the build that
        // wrote it returned: a restored list renders before its refetch, so
        // one from an older build would reach a page that reads newer fields.
        buster: `${CACHE_BUSTER}:${__GATEWAY_BUILD__}`,
        dehydrateOptions: {
          // The default (successful queries only), minus any query with
          // `meta: { persist: false }`, which stays in memory: the invite
          // link lookup keys on the link's secret.
          shouldDehydrateQuery: (query) =>
            query.state.status === "success" && query.meta?.persist !== false,
        },
      }}
    >
      <IconContext.Provider value={ICON_DEFAULTS}>
        <TooltipProvider>
          {/* The Optic finish on every page: the ground and the tokens.
            `data-finish` is on <html> from the first paint. */}
          <OpticFinish />
          <AppRouter />
          <ThemedToaster />
          <FloatingBuildStamp />
          {/* <TanStackRouterDevtools /> */}
        </TooltipProvider>
      </IconContext.Provider>
    </PersistQueryClientProvider>
  );
}

/** The toasts follow the page's theme, not only the OS appearance. */
function ThemedToaster() {
  return <Toaster position="bottom-right" theme={useResolvedTheme()} />;
}

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html suppressHydrationWarning data-finish="optic">
      <head>
        {/* Sets data-theme before the first paint, so a dark theme never
            flashes light. */}
        <script
          dangerouslySetInnerHTML={{ __html: themePreferenceInitScript }}
        />
        <meta charSet="utf-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover"
        />
        <meta name="robots" content="noindex, nofollow" />
        {/* Opt out of automatic link and intent detection on mobile browsers
            (such as Chrome on iOS underlining displayed email addresses). */}
        <meta
          name="format-detection"
          content="telephone=no, date=no, email=no, address=no"
        />
        <meta name="chrome" content="nointentdetection" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta
          name="apple-mobile-web-app-status-bar-style"
          content="black-translucent"
        />
        <meta name="apple-mobile-web-app-title" content="EveryApp" />
        <meta
          name="theme-color"
          content="#101317"
          media="(prefers-color-scheme: dark)"
        />
        <meta
          name="theme-color"
          content="#dfe6ec"
          media="(prefers-color-scheme: light)"
        />
        <meta
          name="description"
          content="Make every app open source. No subscriptions or paywalls. Own your data. Share with the world."
        />
        <link rel="manifest" href="/site.webmanifest" />
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <link rel="icon" type="image/x-icon" href="/favicon.ico" />
        <link
          rel="icon"
          type="image/png"
          sizes="32x32"
          href="/favicon-32x32.png"
        />
        <link
          rel="icon"
          type="image/png"
          sizes="16x16"
          href="/favicon-16x16.png"
        />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <title>EveryApp</title>
        <HeadContent />
      </head>
      <body>
        <ClientOnly>{children}</ClientOnly>
        <Scripts />
      </body>
    </html>
  );
}

export const Route = createRootRoute({
  head: () => ({
    meta: [
      {
        charSet: "utf-8",
      },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1, viewport-fit=cover",
      },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      // The interface's font. The page renders on the client, so without this
      // the browser only asks for the font once text is on screen, paints the
      // fallback first and then rewraps every line when it swaps (a layout
      // shift on each first visit). Latin only; latin-ext stays on demand.
      {
        rel: "preload",
        as: "font",
        type: "font/woff2",
        href: "/fonts/instrument-sans-latin.woff2",
        crossOrigin: "anonymous",
      },
    ],
  }),
  component: RootComponent,
  shellComponent: RootDocument,
});
