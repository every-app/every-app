import { createFileRoute, notFound } from "@tanstack/react-router";
import { key, listings } from "@/explore/catalog";
import { Browse } from "@/explore/browse";
import { buildPageSeo } from "@/lib/seo";

const titles: Record<string, string> = {
  "": "Explore apps",
  community: "Community apps",
  skills: "Explore skills",
};

export const Route = createFileRoute("/explore/$")({
  loader: ({ params }) => {
    const path = (params._splat ?? "").replace(/\/$/, "");
    const selected = listings.find((i) => key(i) === path);
    if (!selected && !Object.hasOwn(titles, path)) throw notFound();
    return { selected, path };
  },
  head: ({ loaderData: d }) =>
    buildPageSeo({
      title: (d?.selected?.name ?? titles[d?.path ?? ""]) + " · EveryApp",
      path: "/explore/" + (d?.path ?? ""),
      description:
        d?.selected?.description ??
        "Explore open source apps from EveryApp and the community. Find an app for your team or a skill for your AI assistant.",
    }),
  component: ExplorePage,
});

function ExplorePage() {
  const { selected, path } = Route.useLoaderData();
  return (
    <Browse
      items={listings}
      selected={selected}
      tab={path === "skills" || path === "community" ? path : "apps"}
    />
  );
}
