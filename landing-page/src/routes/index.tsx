import { track } from "@/lib/analytics";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { getDirectory } from "@/explore/public.functions";
import { homepageApps, initialApps } from "@/home/apps";
import { HomePage } from "@/home/page";
import { buildPageSeo } from "@/lib/seo";
import { joinWaitlist } from "@/lib/waitlist.functions";

export const Route = createFileRoute("/")({
  head: () =>
    buildPageSeo({
      title: "EveryApp | Every app your agents need",
      description:
        "EveryApp is 100% open source. Get sales, marketing and productivity tools in one place. Use AI to customize an existing app or create your own.",
      path: "/",
    }),
  component: Home,
});

function Updates() {
  const [status, setStatus] = useState<
    "idle" | "submitting" | "success" | "error"
  >("idle");
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "submitting") return;
    const email = new FormData(e.currentTarget).get("email");
    if (typeof email !== "string") return;
    setStatus("submitting");
    try {
      await joinWaitlist({ data: email });
      track("updates_subscribed");
      setStatus("success");
    } catch {
      setStatus("error");
    }
  }
  return (
    <div className="updates">
      <h2>Get EveryApp updates</h2>
      <div aria-live="polite">
        {status === "success" ? (
          <p>Thanks. We’ll keep you posted.</p>
        ) : (
          <>
            <form onSubmit={submit}>
              <input
                aria-label="Email address"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="Your email address"
                required
              />
              <button
                className="solid"
                type="submit"
                disabled={status === "submitting"}
              >
                {status === "submitting" ? "Sending…" : "Keep me posted"}
              </button>
            </form>
            {status === "error" && (
              <p>We couldn’t save that address. Please try again.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Home() {
  // The homepage is prerendered. Keep the starter apps immediately usable
  // and refresh from the same public catalog as /explore after hydration.
  const [apps, setApps] = useState(initialApps);
  useEffect(() => {
    let active = true;
    getDirectory()
      .then(({ items }) => {
        if (active) setApps(homepageApps(items));
      })
      .catch(() => {
        // Keep the prerendered apps if Explore is temporarily offline.
      });
    return () => {
      active = false;
    };
  }, []);
  return <HomePage apps={apps} updates={<Updates />} />;
}
