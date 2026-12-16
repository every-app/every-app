import { createServerFn } from "@tanstack/react-start";
import type { Listing } from "./catalog";
import { submissionsEnabled, type ExploreSettings } from "./settings";

export const getDirectory = createServerFn({ method: "GET" }).handler(
  async () => {
    const { env } = await import("cloudflare:workers");
    const result = await env.EXPLORE.getByName("catalog").fetch(
      "https://everyapp.com/api/explore/public",
    );
    if (!result.ok) throw new Error("Could not load the directory.");
    return {
      items: await result.json<Listing[]>(),
      canSubmit: submissionsEnabled(env as Env & ExploreSettings),
    };
  },
);
