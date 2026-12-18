import { useLayoutEffect, useRef } from "react";
import { useLozenge } from "@/client/components/optic/controls";
import { useScrollEdges } from "@/client/hooks/useScrollEdges";
import { linkTo } from "../nav";
// Gateway's PageTabStrip and NavSeg, using local fragment links. Keep the
// active tab visible when moving directly between integration pages on a phone.
export function Tabs({
  active,
  tabs,
  label,
}: {
  active: string;
  tabs: readonly { path: string; label: string }[];
  label: string;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  const lz = useRef<HTMLSpanElement>(null);
  const edges = useScrollEdges(strip);
  useLozenge(box, lz, active);
  useLayoutEffect(() => {
    const node = strip.current;
    const tab = node?.querySelector<HTMLElement>("[data-lz-on]");
    if (node && tab)
      node.scrollLeft =
        tab.offsetLeft - (node.clientWidth - tab.offsetWidth) / 2;
  }, [active]);
  const mask =
    edges.before || edges.after
      ? `linear-gradient(to right, ${edges.before ? "transparent, black 2rem" : "black"}, ${edges.after ? "black calc(100% - 2rem), transparent" : "black"})`
      : undefined;
  return (
    <div
      ref={strip}
      className="o-gw-tabs"
      style={{ maskImage: mask, WebkitMaskImage: mask }}
    >
      <nav ref={box} aria-label={label} className="o-seg o-ws-nav">
        <span ref={lz} className="o-lz o-thick o-cast" aria-hidden />
        {tabs.map((tab) => (
          <a
            key={tab.path}
            href={linkTo(tab.path)}
            data-lz-on={active === tab.path ? "" : undefined}
            aria-current={active === tab.path ? "page" : undefined}
          >
            {tab.label}
          </a>
        ))}
      </nav>
    </div>
  );
}
