import { LinkSimpleIcon } from "@phosphor-icons/react";
import { products, type AppId } from "../data/model";
import { isMoreApp, moreApps } from "../data/moreApps";

const files = import.meta.glob<string>("./app-icons/*", {
  eager: true,
  query: "?url",
  import: "default",
});

export function AppIcon({ id, size = 20 }: { id: AppId; size?: number }) {
  if (id === "scribe")
    return (
      <svg
        className="demo-app-icon"
        aria-hidden
        // The sidebar sizes every svg as a glyph; an app's icon is larger.
        style={{ width: size, height: size }}
        viewBox="0 0 48 48"
        fill="none"
        stroke="#2859c5"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="13" y="3" width="22" height="28" rx="11" fill="#8fbffa" />
        <path d="M13.5 16H35v4a11 11 0 0 1-22 0v-4" fill="white" />
        <path d="M6 20a18 18 0 0 0 36 0M24 38v7m-9 0h18M19 10h.1m5 0h.1m5 0h.1" />
      </svg>
    );
  if (id === "outreach")
    return (
      <LinkSimpleIcon
        className="demo-app-icon demo-link"
        weight="duotone"
        size={size}
        aria-hidden
      />
    );
  const { name, icon } = isMoreApp(id) ? moreApps[id] : products[id];
  if (!icon)
    return (
      <span
        className="demo-app-icon demo-app-letter"
        style={{ width: size, height: size, fontSize: size * 0.45 }}
        aria-hidden
      >
        {name[0]}
      </span>
    );
  return (
    <img
      className="demo-app-icon"
      width={size}
      height={size}
      src={isMoreApp(id) ? files["./app-icons/" + icon] : `/apps/${icon}.svg`}
      alt=""
    />
  );
}
