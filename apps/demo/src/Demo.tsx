import { track } from "./usage";
import { useEffect, useLayoutEffect, useState } from "react";
import { IconContext } from "@phosphor-icons/react";
import { Toaster } from "sonner";
import { OpticFinish } from "@/client/components/optic/OpticFinish";
import { TooltipProvider } from "@/client/components/ui/tooltip";
import { useDemo, change } from "./store";
import { useRoute, type Route } from "./nav";
import { isMoreApp } from "./data/moreApps";
import { Gateway, PlaceholderApp, RemovedApp } from "./ui/Gateway";
import { Scribe } from "./scribe/Scribe";
import { CRM } from "./crm/CRM";
import { Analytics } from "./analytics/Analytics";
import { SEO } from "./seo/SEO";
import { Builder } from "./outreach/Builder";
import { Outreach } from "./outreach/Outreach";
import { Mail } from "./mail/Mail";
import { Intro } from "./ui/Intro";
import { Shell } from "./ui/Shell";
import "./ui/main.css";

export function Demo() {
  const s = useDemo();
  const route = useRoute();
  const home = route.page === "home" && !route.app;
  const app = route.app;
  const available =
    app &&
    !s.workspace.apps[app]?.removed &&
    (app !== "outreach" || !!s.custom);
  useEffect(() => {
    if (app && available) track("app_opened", { app });
  }, [app, available]);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  const dark = s.theme === "system" ? systemDark : s.theme === "dark";
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark
      ? "everyapp-dark"
      : "everyapp";
  }, [dark]);
  useEffect(() => {
    const m = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystemDark(m.matches);
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!home && !s.builderIntroSeen)
      change((d) => {
        d.builderIntroSeen = true;
      });
  }, [home, s.builderIntroSeen]);
  return (
    <IconContext.Provider value={{ weight: "bold", size: 24 }}>
      <OpticFinish />
      <TooltipProvider delay={300}>
        <Shell key={s.session} route={route}>
          <Screen route={route} />
        </Shell>
        {(route.path === "intro" || (home && !s.builderIntroSeen)) && (
          <Intro key={s.session} />
        )}
        <Toaster
          theme={dark ? "dark" : "light"}
          position="bottom-right"
          duration={3000}
        />
      </TooltipProvider>
    </IconContext.Provider>
  );
}

function Screen({ route }: { route: Route }) {
  const s = useDemo();
  if (route.app && s.workspace.apps[route.app]?.removed)
    return <RemovedApp id={route.app} />;
  if (route.app && isMoreApp(route.app))
    return <PlaceholderApp id={route.app} />;
  switch (route.app) {
    case "scribe":
      return <Scribe route={route} />;
    case "mail":
      return <Mail route={route} />;
    case "crm":
      return <CRM route={route} />;
    case "analytics":
      return <Analytics route={route} />;
    case "seo":
      return <SEO route={route} />;
    case "outreach":
      return <Outreach route={route} />;
    default:
      return route.page === "build" ? <Builder /> : <Gateway route={route} />;
  }
}
