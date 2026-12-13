import { PushPinIcon, PushPinSlashIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { AppIcon } from "@/client/components/AppIcon";
import { RowActionsMenu } from "@/client/components/RowActionsMenu";
import { Badge } from "@/client/components/ui/badge";
import { Button } from "@/client/components/ui/button";
import { Card } from "@/client/components/ui/card";
import { DropdownMenuItem } from "@/client/components/ui/dropdown-menu";
import { Skeleton } from "@/client/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/client/components/ui/tooltip";
import { AppLibraryLayout } from "@/client/hooks/useAppLibrary";
import { preconnectTo } from "@/client/lib/appLaunchPrefetch";
import {
  AppStatusLabel,
  appNeedsSetup,
  appStatus,
} from "@/client/lib/appStatus";
import type { UserAccessApp } from "@/types/app";

/**
 * Every card in a layout is the same height: the name is one line, the
 * description at most two (one on a phone's row and in the list), and a
 * status sits beside the name rather than adding a row. A grid card is the
 * icon beside the name and two description lines, so a two-line
 * description ends it: 20 + 24 + 4 + 39 + 20.
 */
function cardHeightClass(list: boolean) {
  return cn("h-16 md:h-27", list && "md:h-13");
}

/**
 * The `ul` of app cards. Under `md`, and in the list view (`o-gw-list`),
 * the cards are rows of one grouped list: the `ul` is the panel and
 * each card drops its own (`gateway.css`, `.o-gw-apps`), since Optic's
 * panel can't be undone by a utility class.
 */
export const APP_LIST_PHONE_SURFACE = "o-gw-apps o-panel o-thick o-cast";

interface AppListItemProps {
  app: UserAccessApp;
  pinned: boolean;
  onTogglePin: () => void;
  /** Opens the setup dialog, for an app that needs setup. */
  onOpenSetup: () => void;
  layout: AppLibraryLayout;
}

/**
 * What a paused card says in place of its description, on phones and to
 * screen readers too (the chip alone can't say it: the body sits under
 * the link overlay, so nothing in it takes a hover).
 */
export const PAUSED_CARD_SENTENCE =
  "Monthly cap reached. An owner or admin can raise it under Settings → Usage & limits.";

/**
 * What a deploying card says in place of its description: what is
 * happening, that the launcher polls, and that opening the app (the card
 * is a link) finishes the deploy once the Gateway can reach the Worker.
 */
export const DEPLOYING_CARD_SENTENCE = "Deploying. Open it to finish.";

/** What a card says once a deploy has been binding for ten minutes. */
export const STALLED_CARD_SENTENCE =
  "Open the app to finish deploying. If it won't open, run everyapp status in its folder, then deploy again.";

/**
 * The app is a normal link; pinning is a separate, keyboard-accessible
 * action. An app that needs setup is no link: the card (its badge
 * included) opens the setup dialog instead. A paused app (at its monthly
 * cap) opens as it did, since only its provider calls are refused: its
 * one chip says Paused and its description says who raises the cap. A
 * deploying app is a link too, since a visit is what makes it live: its
 * chip says Deploying (or Deploy stalled after ten minutes) and its
 * description says the page is checking.
 *
 * At rest a card carries no marks: the pin shows on hover and keyboard
 * focus, and stays, filled, while the app is pinned. A touch screen has no
 * hover, so there the card's ⋯ menu pins, and a pinned app keeps a filled
 * pin by its name (`.o-gw-app` in gateway.css).
 */
export function AppListItem({
  app,
  pinned,
  onTogglePin,
  onOpenSetup,
  layout,
}: AppListItemProps) {
  const status = appStatus(app);
  const routable = status.opens;
  const needsSetup = appNeedsSetup(app);
  const paused = status.label === AppStatusLabel.Paused;
  const deploying =
    status.label === AppStatusLabel.Deploying ||
    status.label === AppStatusLabel.Stalled;
  const sentence =
    status.label === AppStatusLabel.Paused
      ? PAUSED_CARD_SENTENCE
      : status.label === AppStatusLabel.Deploying
        ? DEPLOYING_CARD_SENTENCE
        : status.label === AppStatusLabel.Stalled
          ? STALLED_CARD_SENTENCE
          : null;
  const list = layout === AppLibraryLayout.List;
  const pinLabel = `${pinned ? "Unpin" : "Pin"} ${app.name}`;
  // Open the connection to the app while the pointer rests on the card
  // (lib/appLaunchPrefetch); an app that opens always has a hostname.
  const { hostname } = app;
  const warm = hostname ? () => preconnectTo(hostname) : undefined;
  // The exception a card names: Paused on an app that is at its cap,
  // Deploying on one still deploying, else the state of an app that doesn't
  // open. An app that opens, the usual case, has no mark. A phone's row
  // has it beside the name; from md the name keeps its whole line, so the
  // grid card leads its description with it and the list ends the row
  // with it.
  const marked = paused || deploying || !routable;
  const chip = marked ? (
    <Badge variant={status.variant} className="shrink-0 md:hidden!">
      {status.label}
    </Badge>
  ) : null;
  const leadChip =
    marked && !list ? (
      <Badge
        variant={status.variant}
        className="mr-1.5 hidden! align-baseline md:inline-flex!"
      >
        {status.label}
      </Badge>
    ) : null;
  const body = (
    <>
      <AppIcon
        app={app}
        className={cn("row-span-2 size-10 rounded-lg", list && "md:size-8")}
      />
      <div
        className={cn(
          "min-w-0 pr-12 md:pr-0",
          list && "md:flex md:items-baseline md:gap-3",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            // Clear of the grid card's pin in its top right corner.
            list ? "md:max-w-1/2 md:shrink-0" : "md:pr-8",
          )}
        >
          <h3
            className={cn(
              "truncate text-sm font-semibold tracking-tight md:text-base",
              list && "md:text-sm md:leading-5",
            )}
          >
            {app.name}
          </h3>
          {chip}
          {pinned ? (
            <PushPinIcon
              weight="fill"
              className="o-gw-pinned-mark size-3 shrink-0 text-(--o-ink-2)"
              aria-hidden
            />
          ) : null}
        </div>
        <p
          className={cn(
            // Optic's reset takes a p's margin: the grid card's 4px needs `!`.
            "line-clamp-1 text-xs leading-5 text-muted-foreground md:line-clamp-2 md:leading-relaxed",
            list ? "md:line-clamp-none md:truncate md:leading-5" : "md:mt-1!",
          )}
        >
          {leadChip}
          {sentence ?? app.description}
        </p>
      </div>
      <div
        className={cn(
          // Centered on a phone's row by a translate, which only applies
          // there: any translate makes this the pin's containing block,
          // and the grid card pins it to the card's own corner. The translate
          // also makes it a stacking context, so it takes the z-index that
          // lifts its buttons over the card's link.
          "absolute top-1/2 right-2 z-10 flex items-center text-xs font-medium max-md:-translate-y-1/2 md:static",
          list && "md:gap-2 md:self-center md:justify-end",
        )}
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label={pinLabel}
                aria-pressed={pinned}
                onClick={onTogglePin}
                className={cn(
                  "o-gw-pin pointer-events-auto relative z-10 text-muted-foreground",
                  // Optic's buttons set their position; the grid's pin
                  // takes the card's top right corner.
                  !list && "md:absolute! md:top-3 md:right-3",
                  pinned && "text-(--o-ink)!",
                )}
              />
            }
          >
            <PushPinIcon
              weight={pinned ? "fill" : undefined}
              className="size-3.5"
              aria-hidden
            />
          </TooltipTrigger>
          <TooltipContent>{pinLabel}</TooltipContent>
        </Tooltip>
        <RowActionsMenu
          label={`Actions for ${app.name}`}
          className={cn(
            "o-gw-app-menu pointer-events-auto relative z-10",
            !list && "md:absolute! md:top-3 md:right-3",
          )}
        >
          <DropdownMenuItem onClick={onTogglePin}>
            {pinned ? <PushPinSlashIcon /> : <PushPinIcon />}
            {pinned ? "Unpin" : "Pin"}
          </DropdownMenuItem>
        </RowActionsMenu>
        {list && marked ? (
          <Badge variant={status.variant} className="hidden! md:inline-flex!">
            {status.label}
          </Badge>
        ) : null}
      </div>
    </>
  );
  const bodyClass = cn(
    "grid min-h-0 flex-1 grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-3 px-4 py-3 md:items-start md:rounded-xl md:p-5",
    list &&
      "md:grid-cols-[2rem_minmax(0,1fr)_auto] md:items-center md:px-4 md:py-2",
  );
  // A grid card's focus ring follows its corners; a list row is flush in
  // its panel, as on a phone.
  const overlayClass = cn(
    "absolute inset-0 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--o-focus)",
    !list && "md:rounded-xl",
  );

  return (
    <li>
      <Card
        className={cn(
          "o-gw-app group relative gap-0 py-0 transition-colors motion-reduce:transition-none",
          cardHeightClass(list),
          routable
            ? "hover:border-foreground/25"
            : "bg-card/60 max-md:bg-muted/60",
          needsSetup && "hover:border-foreground/25",
        )}
      >
        <div className={cn(bodyClass, "pointer-events-none")}>{body}</div>
        {routable ? (
          <a
            href={`//${app.hostname}`}
            aria-label={`Open ${app.name}`}
            onPointerEnter={warm}
            onFocus={warm}
            onTouchStart={warm}
            className={overlayClass}
          />
        ) : needsSetup ? (
          <button
            type="button"
            aria-label={`Set up ${app.name}`}
            aria-haspopup="dialog"
            onClick={onOpenSetup}
            className={cn(overlayClass, "cursor-pointer")}
          />
        ) : null}
      </Card>
    </li>
  );
}

export function AppListItemSkeleton({ layout }: { layout: AppLibraryLayout }) {
  const list = layout === AppLibraryLayout.List;
  return (
    <li>
      <Card
        className={cn(
          "flex-row items-center gap-3 px-4 py-3 md:items-start md:p-5",
          cardHeightClass(list),
          list && "md:items-center md:px-4 md:py-2",
        )}
      >
        <Skeleton
          className={cn("size-10 shrink-0 rounded-lg", list && "md:size-8")}
        />
        <div
          className={cn(
            "flex-1 space-y-2 md:pt-1",
            list &&
              "md:flex md:min-w-0 md:items-center md:gap-3 md:space-y-0 md:pt-0",
          )}
        >
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3 w-3/4" />
        </div>
      </Card>
    </li>
  );
}
