import type { Listing } from "./catalog";

// Explore isn't prerendered. The build and the route use the same set of
// cards, including the listings known at build time.
export const directoryCards = {
  apps: "Explore open source apps",
  community: "Community apps",
  skills: "Explore agent skills",
  status: "Submission status",
  submit: "Submit your app to the directory",
  "submit-skill": "Submit your skill to the directory",
};

export function directoryImage(name: keyof typeof directoryCards) {
  return { path: `/og/explore/${name}.png`, alt: directoryCards[name] };
}

export function listingImage(key: string, item: Listing) {
  return { path: `/og/explore/${key}.png`, alt: item.name };
}
