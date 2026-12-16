import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react";
import { useInSection } from "@/client/components/sectionContext";

// A `DataTable`'s filters. In a settings section they sit in the section's
// head, before its actions, as Optic's filter fields do; outside one, on a
// row above the table's headers.

/** Filter controls, then actions or a count. */
export function DataTableToolbar({
  children,
  actions,
}: {
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const section = useInSection();
  if (section) {
    return section.toolbar
      ? createPortal(
          <>
            {children}
            {actions}
          </>,
          section.toolbar,
        )
      : null;
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-(--o-pad) py-3 shadow-[inset_0_-1px_0_var(--o-line)]">
      {/* The whole row on a phone, so a search box fills it. */}
      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        {children}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </div>
  );
}

/** A search box for a toolbar. The table filters its rows on `value`. */
export function DataTableSearch({
  label,
  value,
  onChange,
}: {
  /** The accessible name, also the placeholder: "Search apps". */
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <label className="o-field o-ws-filter">
      <MagnifyingGlassIcon aria-hidden />
      <input
        ref={inputRef}
        type="search"
        aria-label={label}
        placeholder={`${label}…`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            onChange("");
          }
        }}
      />
      {value ? (
        <button
          type="button"
          className="o-ws-clear"
          aria-label="Clear search"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <XIcon aria-hidden />
        </button>
      ) : null}
    </label>
  );
}
