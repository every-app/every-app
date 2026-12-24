import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import type { CSSProperties, ReactNode } from "react";
import { Toaster } from "sonner";
import { AppShell } from "@/client/components/AppShell";
import {
  themePreferenceInitScript,
  useThemePreference,
} from "@/client/lib/theme";
import appCss from "@/client/styles/app.css?url";
import { getFrame } from "@/serverFunctions/gateway";

export const Route = createRootRoute({
  // The app's name, and where the Gateway is: the way back to it (AppShell),
  // and the theme pick the app shares with the launcher and every other app.
  loader: () => getFrame(),
  staleTime: Infinity,
  head: ({ loaderData }) => ({
    meta: [
      ...(loaderData ? [{ title: loaderData.name }] : []),
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
    ],
    links: [
      // Before the stylesheet asks for it, so text doesn't redraw in it later.
      {
        rel: "preload",
        href: "/fonts/instrument-sans-latin.woff2",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
      },
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: "/favicon.ico" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
    ],
  }),
  shellComponent: RootDocument,
  // Every page sits in the frame, with its way back to EveryApp.
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});

const toasterStyle: CSSProperties & Record<`--${string}`, string> = {
  fontFamily: "inherit",
  "--normal-bg": "var(--popover)",
  "--normal-text": "var(--popover-foreground)",
  "--normal-border": "var(--border)",
  "--border-radius": "var(--radius)",
};

/** Toasts ("Copied") in the app's theme and colours. */
function ThemedToaster() {
  const { themePreference } = useThemePreference();
  return (
    <Toaster
      theme={themePreference}
      position="bottom-right"
      style={toasterStyle}
    />
  );
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Sets the theme before the first paint: dark never flashes light. */}
        <script
          dangerouslySetInnerHTML={{ __html: themePreferenceInitScript }}
        />
        <HeadContent />
      </head>
      <body>
        {children}
        <ThemedToaster />
        <Scripts />
      </body>
    </html>
  );
}
