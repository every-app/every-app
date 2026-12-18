import { LinkSimpleIcon } from "@phosphor-icons/react";
import { products, type AppId } from "../data/model";

export function AppIcon({ id, size = 20 }: { id: AppId; size?: number }) {
  if (id === "scribe")
    return (
      <svg
        className="demo-app-icon"
        aria-hidden
        width={size}
        height={size}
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
  return (
    <img
      className="demo-app-icon"
      width={size}
      height={size}
      src={"/apps/" + products[id].icon + ".svg"}
      alt=""
    />
  );
}
