import { createFileRoute, notFound } from "@tanstack/react-router";
import { getDirectory } from "@/explore/public.functions";
import { key } from "@/explore/catalog";
import { ExplorePage } from "@/explore/page";
import { buildPageSeo } from "@/lib/seo";

const titles: Record<string, string> = {
  "": "Explore apps",
  community: "Community apps",
  skills: "Explore skills",
  submit: "Share your work",
  status: "Submission status",
  admin: "Review submissions",
};

export const Route = createFileRoute("/explore/$")({
  validateSearch: (search) => ({
    type: search.type === "skills" ? ("skills" as const) : undefined,
  }),
  loader: async ({ params }) => {
    const path = (params._splat ?? "").replace(/\/$/, "");
    const { items, canSubmit } = await getDirectory();
    const selected = items.find((i) => key(i) === path);
    if (!selected && !Object.hasOwn(titles, path)) throw notFound();
    return { items, selected, path, canSubmit };
  },
  head: ({ loaderData: d }) =>
    buildPageSeo({
      title: (d?.selected?.name ?? titles[d?.path ?? ""]) + " · EveryApp",
      path: "/explore/" + (d?.path ?? ""),
      description:
        d?.selected?.description ??
        "Explore open source apps from EveryApp and the community. Find an app for your team or a skill for your AI assistant.",
      noindex:
        d?.path === "admin" || d?.path === "status" || d?.path === "submit",
    }),
  component: () => <ExplorePage {...Route.useLoaderData()} />,
});
