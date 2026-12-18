import { cn } from "cn";
import { MagnifyingGlassIcon, WifiSlashIcon, XIcon } from "@phosphor-icons/react";
import { useRef, type KeyboardEvent } from "react";
import { Panel, PanelHead } from "../components/optic/Panel";
import { Button } from "../components/ui/button";
import { dayLabel, timeOfDay } from "../lib/dates";
import { snippetParts } from "../lib/highlight";
import type { Loadable, SearchField, SearchResult } from "../types";
import {
  EmptyState,
  ErrorState,
  ScreenBody,
  ScreenTitle,
  ownerLabel,
} from "./parts";

export type SearchResults =
  | { status: "idle" }
  /** Search runs on the server: offline, or signed out, there's nothing to search with. */
  | { status: "offline"; message?: string }
  | Loadable<{ results: SearchResult[]; hasMore: boolean }>;

export const OFFLINE_SEARCH =
  "Search needs a connection. Your meetings come back when you're online.";

export interface SearchScreenProps {
  query: string;
  onQueryChange: (query: string) => void;
  results: SearchResults;
  onOpen: (result: SearchResult) => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  onRetry?: () => void;
  now?: Date;
}

/** The badge for where a result matched; a title match is shown by highlighting the title. */
export const fieldLabel: Record<Exclude<SearchField, "title">, string> = {
  notes: "Notes",
  jottings: "Jottings",
  transcript: "Transcript",
};

/** A snippet as text, with the matched words marked. Never parsed as markup. */
export function Highlighted({
  text,
  ranges,
  className,
}: {
  text: string;
  ranges: SearchResult["snippet"]["ranges"];
  className?: string;
}) {
  return (
    <span className={className}>
      {snippetParts(text, ranges).map((part, i) =>
        part.match ? (
          <mark key={i} className="o-sr-mark">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </span>
  );
}

/** Up and down move between the box and the results; Enter opens one. */
function moveFocus(
  event: KeyboardEvent<HTMLElement>,
  list: HTMLElement | null,
) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const items = Array.from(
    list?.querySelectorAll<HTMLButtonElement>("[data-search-result]") ?? [],
  );
  if (items.length === 0) return;
  event.preventDefault();
  const at = items.indexOf(event.currentTarget as HTMLButtonElement);
  if (event.key === "ArrowDown")
    items[Math.min(items.length - 1, at + 1)]?.focus();
  else if (at <= 0)
    list?.parentElement
      ?.querySelector<HTMLInputElement>("[data-slot='search-input']")
      ?.focus();
  else items[at - 1]?.focus();
}

export function SearchScreen(props: SearchScreenProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const { query, results } = props;
  return (
    <ScreenBody
      head={
        <>
          <ScreenTitle>Search</ScreenTitle>
          <div className="o-band">
            <div className="o-search o-lens o-mac-search-bar">
              <label className="o-q o-mac-q">
                <MagnifyingGlassIcon aria-hidden />
                <input
                  data-slot="search-input"
                  type="search"
                  aria-label="Search meetings"
                  placeholder="Search titles, notes, transcripts and your jottings"
                  autoFocus
                  value={query}
                  maxLength={200}
                  onChange={(event) => props.onQueryChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && query) {
                      event.preventDefault();
                      props.onQueryChange("");
                    } else moveFocus(event, listRef.current);
                  }}
                />
              </label>
              {query && (
                <div className="o-search-tools">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Clear search"
                    onClick={() => props.onQueryChange("")}
                  >
                    <XIcon aria-hidden />
                  </Button>
                </div>
              )}
            </div>
          </div>
        </>
      }
    >
      {results.status === "idle" ? (
        // The field's placeholder says what is searched; this says how.
        <p className="o-mac-hint">
          Every word has to match, from the start of a word.
        </p>
      ) : results.status === "offline" ? (
        <EmptyState panel icon={WifiSlashIcon} title="You're offline">
          {results.message ?? OFFLINE_SEARCH}
        </EmptyState>
      ) : results.status === "loading" ? (
        <Panel>
          <ul className="o-sr-list" aria-busy aria-label="Loading">
            {[0, 1, 2, 3, 4].map((i) => (
              <li key={i} className="o-sr-row o-sr-ghost">
                <span className="o-ghost" style={{ width: `${48 - i * 5}%` }} />
                <span className="o-ghost" style={{ width: `${78 - i * 6}%` }} />
              </li>
            ))}
          </ul>
        </Panel>
      ) : results.status === "error" ? (
        <ErrorState panel message={results.message} onRetry={props.onRetry} />
      ) : results.data.results.length === 0 ? (
        <EmptyState
          panel
          icon={MagnifyingGlassIcon}
          title={`No meetings match “${query.trim()}”`}
        >
          Try fewer words, or the start of a word.
        </EmptyState>
      ) : (
        <Panel labelledBy="search-results">
          <PanelHead id="search-results" title="Results" />
          <ul
            ref={listRef}
            aria-label="Search results"
            className="o-sr-list"
          >
            {results.data.results.map((result) => (
              <li key={result.meeting.id}>
                <ResultRow
                  result={result}
                  now={props.now}
                  onOpen={() => props.onOpen(result)}
                  onKeyDown={(event) => moveFocus(event, listRef.current)}
                />
              </li>
            ))}
          </ul>
          {results.data.hasMore && props.onLoadMore && (
            <div className="o-sr-more">
              <Button
                variant="ghost"
                size="sm"
                onClick={props.onLoadMore}
                pending={props.loadingMore}
              >
                More results
              </Button>
            </div>
          )}
        </Panel>
      )}
    </ScreenBody>
  );
}

function ResultRow({
  result,
  now,
  onOpen,
  onKeyDown,
}: {
  result: SearchResult;
  now?: Date;
  onOpen: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      data-search-result
      onClick={onOpen}
      onKeyDown={onKeyDown}
      className="o-sr-row"
    >
      <ResultContent result={result} now={now} />
    </button>
  );
}

/** A result's title, date, matched-field badge and highlighted snippet (shared with the palette). */
export function ResultContent({
  result,
  now,
  compact = false,
}: {
  result: SearchResult;
  now?: Date;
  compact?: boolean;
}) {
  const { meeting, field, snippet } = result;
  const when = new Date(meeting.startsAt);
  return (
    <>
      <span className="o-sr-top">
        <span className="o-sr-title">
          {field === "title" ? (
            <Highlighted text={snippet.text} ranges={snippet.ranges} />
          ) : (
            meeting.title
          )}
        </span>
        {/* Whose meeting, beside its title, as in Shared with me's rows. */}
        {!meeting.mine && (
          <span className="o-sr-by">{ownerLabel(meeting)}</span>
        )}
        {field !== "title" && (
          <span className="o-sr-field">{fieldLabel[field]}</span>
        )}
        <span className="o-sr-when">
          {dayLabel(when, now)}
          {!compact && <>, {timeOfDay(meeting.startsAt)}</>}
        </span>
      </span>
      {field !== "title" && (
        <Highlighted
          text={snippet.text}
          ranges={snippet.ranges}
          className={cn("o-sr-snippet", compact && "o-sr-one-line")}
        />
      )}
    </>
  );
}
