import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import type { UserAccessApp } from "@/types/app";

/**
 * The launcher icon the app's manifest names, else the app's favicon, else
 * the first letter of its name: an image that fails to load gives way to
 * the next. The Gateway's own address comes first (`/app-icon/<hostname>`,
 * server/app-icon.ts: the manifest's icon, else the favicon, read from the
 * app's Worker), since the app's host is behind Cloudflare Access and
 * answers only a browser that opened the app lately. The app's host stays
 * as the next try, for an icon the Gateway doesn't serve (one the app's
 * code answers, not a static file; a third-party app's). The app draws its
 * icon's whole tile; this only rounds its corners.
 *
 * The letter holds the tile until an image has loaded, so a tile is never
 * an empty square while the tries run (each failed one can take a while).
 */
export function AppIcon({
  app,
  className,
}: {
  app: Pick<UserAccessApp, "name" | "hostname" | "status" | "icon">;
  className?: string;
}) {
  const [failedSrcs, setFailedSrcs] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const image = useRef<HTMLImageElement>(null);
  const src =
    app.hostname && app.status === "active"
      ? [
          `/app-icon/${app.hostname}`,
          ...[app.icon, "/favicon.ico"]
            .filter((path): path is string => path !== null)
            .map((path) => `//${app.hostname}${path}`),
        ].find((candidate) => !failedSrcs.has(candidate))
      : undefined;

  // An image that settled before hydration fired its event unheard: read
  // how it ended. No width means it broke, or it is an SVG with no size of
  // its own; decoding tells the two apart.
  useEffect(() => {
    const element = image.current;
    if (!src || !element?.complete) return;
    if (element.naturalWidth > 0) {
      setLoadedSrc(src);
      return;
    }
    let current = true;
    element.decode().then(
      () => current && setLoadedSrc(src),
      () => current && setFailedSrcs((failed) => new Set(failed).add(src)),
    );
    return () => {
      current = false;
    };
  }, [src]);

  const shown = src !== undefined && loadedSrc === src;

  return (
    <span
      aria-hidden
      className={cn(
        "relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-foreground/5 text-lg font-medium",
        className,
      )}
    >
      {shown ? null : (Array.from(app.name.trim())[0]?.toUpperCase() ?? "?")}
      {src ? (
        <img
          key={src}
          ref={image}
          src={src}
          alt=""
          className={cn(
            "absolute inset-0 size-full object-contain",
            !shown && "opacity-0",
          )}
          decoding="async"
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrcs((failed) => new Set(failed).add(src))}
        />
      ) : null}
    </span>
  );
}
