const DEFAULT_SITE_URL = "https://everyapp.com";

// Pages without a dedicated card share the homepage image.
const OG_IMAGE_PATH = "/og/home.png";
const OG_IMAGE_ALT =
  "EveryApp. Every app your agents need. 100% open source on GitHub. everyapp.com.";

export const SITE_URL = (
  process.env.SITE_URL ??
  process.env.VITE_SITE_URL ??
  DEFAULT_SITE_URL
).replace(/\/+$/, "");

export function toCanonicalPath(path: string): string {
  if (!path || path === "/") return "/";

  const normalized = path.startsWith("/") ? path : `/${path}`;
  return normalized.replace(/\/+$/, "");
}

export function toCanonicalUrl(path: string): string {
  return new URL(toCanonicalPath(path), `${SITE_URL}/`).href;
}

type BuildSeoParams = {
  title: string;
  path: string;
  description?: string;
  titleSuffix?: string;
  // Use the visible heading on prerendered cards, even when SEO uses a longer title.
  cardTitle?: string;
  ogType?: "website" | "article";
  noindex?: boolean;
  // A page with a card of its own, drawn by name in the card generator.
  image?: { path: string; alt: string };
};

export function buildPageSeo({
  title,
  path,
  description,
  titleSuffix,
  cardTitle,
  ogType = "website",
  noindex = false,
  image,
}: BuildSeoParams) {
  const fullTitle = titleSuffix ? `${title} | ${titleSuffix}` : title;
  const canonicalPath = toCanonicalPath(path);
  const canonicalUrl = toCanonicalUrl(canonicalPath);

  // Scrapers ignore a relative image URL.
  const imageUrl = toCanonicalUrl(
    image?.path ?? (cardTitle ? `/og${canonicalPath}.png` : OG_IMAGE_PATH),
  );
  // The card generator reads a title card's title from this alt text.
  const imageAlt = image?.alt ?? cardTitle ?? OG_IMAGE_ALT;

  return {
    meta: [
      { title: fullTitle },
      ...(description ? [{ name: "description", content: description }] : []),
      { property: "og:site_name", content: "EveryApp" },
      { property: "og:type", content: ogType },
      { property: "og:title", content: fullTitle },
      ...(description
        ? [{ property: "og:description", content: description }]
        : []),
      { property: "og:url", content: canonicalUrl },
      { property: "og:image", content: imageUrl },
      { property: "og:image:alt", content: imageAlt },
      { property: "og:image:type", content: "image/png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: fullTitle },
      ...(description
        ? [{ name: "twitter:description", content: description }]
        : []),
      { name: "twitter:image", content: imageUrl },
      { name: "twitter:image:alt", content: imageAlt },
      ...(noindex ? [{ name: "robots", content: "noindex" }] : []),
    ],
    links: [{ rel: "canonical", href: canonicalUrl }],
  };
}
