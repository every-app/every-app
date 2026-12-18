import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { cn } from "cn";
import { ArrowRightIcon, MagnifyingGlassIcon, WifiSlashIcon } from "@phosphor-icons/react";
import { useEffect, useId, useState } from "react";
import type { SearchResult } from "../types";
import {
  OFFLINE_SEARCH,
  ResultContent,
  type SearchResults,
} from "./SearchScreen";

export interface SearchPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  query: string;
  onQueryChange: (query: string) => void;
  results: SearchResults;
  /** Open a result's meeting (the palette closes). */
  onOpen: (result: SearchResult) => void;
  /** "Show all results": the full search page for this query. */
  onShowAll?: () => void;
  now?: Date;
}

/**
 * ⌘K: a quiet search over every meeting. Focus stays in the box; ↑/↓ moves through the results,
 * Enter opens one, Esc closes.
 */
export function SearchPalette(props: SearchPaletteProps) {
  const { results, query } = props;
  const listId = useId();
  const items = results.status === "ready" ? results.data.results : [];
  const showAll =
    results.status === "ready" && results.data.hasMore && !!props.onShowAll;
  const count = items.length + (showAll ? 1 : 0);
  const [active, setActive] = useState(0);
  // A new set of results starts at the top.
  const signature = `${results.status}:${items.map((r) => r.meeting.id).join(",")}`;
  useEffect(() => setActive(0), [signature]);

  const choose = (index: number) => {
    if (index < items.length) props.onOpen(items[index]!);
    else if (showAll) props.onShowAll?.();
  };

  return (
    <DialogPrimitive.Root
      open={props.open}
      onOpenChange={(open) => props.onOpenChange(open)}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          data-slot="dialog-overlay"
          className="fixed inset-0 z-50 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        />
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          aria-label="Search meetings"
          className="o-pal fixed left-1/2 top-[14%] z-50 -translate-x-1/2 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-[0.98] data-closed:animate-out data-closed:fade-out-0"
        >
          <div className="o-pal-head">
            {results.status === "loading" ? (
              <span className="o-spin" aria-hidden />
            ) : (
              <MagnifyingGlassIcon aria-hidden />
            )}
            <input
              data-slot="palette-input"
              role="combobox"
              aria-label="Search meetings"
              aria-expanded={count > 0}
              aria-controls={listId}
              aria-activedescendant={
                count > 0 ? `${listId}-${active}` : undefined
              }
              aria-autocomplete="list"
              autoFocus
              placeholder="Search meetings"
              value={query}
              maxLength={200}
              onChange={(event) => props.onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" && count > 0) {
                  event.preventDefault();
                  setActive((a) => (a + 1) % count);
                } else if (event.key === "ArrowUp" && count > 0) {
                  event.preventDefault();
                  setActive((a) => (a - 1 + count) % count);
                } else if (event.key === "Enter" && count > 0) {
                  event.preventDefault();
                  choose(active);
                }
              }}
            />
            <kbd className="o-kbd">esc</kbd>
          </div>

          <div className="o-pal-body">
            {results.status === "idle" ? (
              <Quiet>
                Type to search titles, notes, transcripts and your jottings.
              </Quiet>
            ) : results.status === "offline" ? (
              <Quiet icon={<WifiSlashIcon aria-hidden />}>
                {results.message ?? OFFLINE_SEARCH}
              </Quiet>
            ) : results.status === "error" ? (
              <Quiet tone="error">{results.message}</Quiet>
            ) : results.status === "loading" ? (
              <Quiet>Searching…</Quiet>
            ) : items.length === 0 ? (
              <Quiet>No meetings match “{query.trim()}”.</Quiet>
            ) : (
              <ul
                id={listId}
                role="listbox"
                aria-label="Results"
                className="o-pal-list"
              >
                {items.map((result, i) => (
                  <li
                    key={result.meeting.id}
                    id={`${listId}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    onMouseMove={() => setActive(i)}
                    onClick={() => choose(i)}
                    className="o-pal-item"
                  >
                    <ResultContent result={result} now={props.now} compact />
                  </li>
                ))}
                {showAll && (
                  <li
                    id={`${listId}-${items.length}`}
                    role="option"
                    aria-selected={active === items.length}
                    onMouseMove={() => setActive(items.length)}
                    onClick={() => choose(items.length)}
                    className="o-pal-item o-pal-all"
                  >
                    <ArrowRightIcon aria-hidden />
                    Show all results
                  </li>
                )}
              </ul>
            )}
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function Quiet({
  children,
  icon,
  tone,
}: {
  children: React.ReactNode;
  icon?: React.ReactNode;
  tone?: "error";
}) {
  return (
    <p role="status" className={cn("o-pal-quiet", tone === "error" && "o-bad")}>
      {icon}
      {children}
    </p>
  );
}
