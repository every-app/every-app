// Frontmatter dates parse as UTC midnight; format in UTC so readers west of
// UTC don't see the previous day and SSR matches hydration.
export function PostDate({
  date,
  className,
}: {
  date: string;
  className?: string;
}) {
  return (
    <time dateTime={date} className={className}>
      {new Date(date).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      })}
    </time>
  );
}

/** Shown on a draft post and its index card; drafts exist only under `vite dev`. */
export function DraftBadge() {
  return (
    <span className="rounded-full border border-amber-400/40 px-2 py-0.5 text-xs font-medium text-[var(--accent)]">
      Draft
    </span>
  );
}
