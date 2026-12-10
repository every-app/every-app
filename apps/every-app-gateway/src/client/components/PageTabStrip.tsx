import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { LinkOptions } from "@tanstack/react-router";
import { NavLink } from "@/client/components/NavLink";
import { NavSeg } from "@/client/components/optic/workspace";
import { useScrollEdges } from "@/client/hooks/useScrollEdges";

/** One tab of a page. */
interface PageTab<Value extends string> {
  value: Value;
  label: string;
  /** The tab's page: each tab is a link to it. */
  to: LinkOptions["to"];
  /** After the label: a count that needs attention, for example. */
  badge?: ReactNode;
}

/** How far an edge of the tab strip fades while there is more past it. */
const TAB_FADE = "2rem";

/**
 * The tabs under a page's title (Manage workspace, Your connections): Optic's
 * section nav, links in a recessed well with a glass lozenge under the open
 * one. They scroll sideways on a phone instead of being cut off: the open tab
 * is scrolled into view, and each edge fades while there are tabs past it.
 */
export function PageTabStrip<Value extends string>({
  label,
  tabs,
  activeTab,
}: {
  /** The accessible name of the nav: the page's title. */
  label: string;
  tabs: readonly PageTab<Value>[];
  activeTab: Value;
}) {
  const stripRef = useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(stripRef);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    const active = strip?.querySelector<HTMLElement>("[data-lz-on]");
    if (!strip || !active) return;
    strip.scrollLeft =
      active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
  }, [activeTab]);

  const mask =
    edges.before || edges.after
      ? `linear-gradient(to right, ${edges.before ? `transparent, black ${TAB_FADE}` : "black"}, ${edges.after ? `black calc(100% - ${TAB_FADE}), transparent` : "black"})`
      : undefined;

  return (
    <div
      ref={stripRef}
      className="o-gw-tabs"
      style={{ maskImage: mask, WebkitMaskImage: mask }}
    >
      <NavSeg label={label}>
        {tabs.map(({ value, label: tabLabel, to, badge }) => (
          <NavLink
            key={value}
            to={to}
            // The open tab links to its page as it is now, so a click on it
            // keeps what the page holds in the address (Activity's view).
            search={value === activeTab || undefined}
            current={value === activeTab}
            data-lz-on={value === activeTab ? "" : undefined}
          >
            {tabLabel}
            {badge}
          </NavLink>
        ))}
      </NavSeg>
    </div>
  );
}
