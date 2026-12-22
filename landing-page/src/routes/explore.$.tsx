import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { getDirectory } from "@/explore/public.functions";
import { directoryImage, listingImage } from "@/explore/cards";
import { byEveryApp, key, seeds, type Listing } from "@/explore/catalog";
import { ExplorePage } from "@/explore/page";
import { buildPageSeo } from "@/lib/seo";

const titles: Record<string, string> = {
  "": "Explore apps",
  community: "Community apps",
  skills: "Explore skills",
  submit: "Share your work",
  status: "Submission status",
};

// Listings that were renamed, by their old address.
const movedPages: Record<string, string> = {
  "skills/every-app/every-app/skills/port-to-every-app":
    "skills/every-app/every-app/skills/every-app-mvp",
};

function shareImage(
  path: string,
  selected: Listing | undefined,
  skill: boolean,
) {
  if (selected) {
    // A published edit can replace a built-in listing. Only use its
    // prebuilt card while the displayed name still matches.
    if (seeds.some((s) => key(s) === path && s.name === selected.name))
      return listingImage(path, selected);
    if (selected.kind === "skills") return directoryImage("skills");
    return directoryImage(byEveryApp(selected) ? "apps" : "community");
  }
  if (path === "submit")
    return directoryImage(skill ? "submit-skill" : "submit");
  if (path === "skills" || path === "community" || path === "status")
    return directoryImage(path);
  return directoryImage("apps");
}

export const Route = createFileRoute("/explore/$")({
  validateSearch: (search) => ({
    type: search.type === "skills" ? ("skills" as const) : undefined,
  }),
  loaderDeps: ({ search }) => ({ type: search.type }),
  loader: async ({ params, deps }) => {
    const path = (params._splat ?? "").replace(/\/$/, "");
    if (Object.hasOwn(movedPages, path))
      throw redirect({
        href: "/explore/" + movedPages[path],
        statusCode: 301,
      });
    const { items, canSubmit } = await getDirectory();
    const selected = items.find((i) => key(i) === path);
    if (!selected && !Object.hasOwn(titles, path)) throw notFound();
    const image = shareImage(
      path,
      selected,
      canSubmit && deps.type === "skills",
    );
    return { items, selected, path, canSubmit, image };
  },
  head: ({ loaderData: d }) =>
    buildPageSeo({
      title: (d?.selected?.name ?? titles[d?.path ?? ""]) + " · EveryApp",
      path: "/explore/" + (d?.path ?? ""),
      image: d?.image,
      description:
        d?.path === "submit"
          ? d.image.alt + "."
          : (d?.selected?.description ??
            "Explore open source apps from EveryApp and the community. Find an app for your team or a skill for your AI assistant."),
      noindex: d?.path === "status" || d?.path === "submit",
    }),
  component: () => <ExplorePage {...Route.useLoaderData()} />,
});
