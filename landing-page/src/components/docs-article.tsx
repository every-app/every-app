import { track, type CopyDetails } from "@/lib/analytics";
import setupPrompt from "../../content/docs/setup-prompt.txt?raw";
import type { ReactNode } from "react";
import { use } from "react";
import type { PageData } from "fumadocs-core/source";
import type { MacroAsyncDocEntry } from "fumadocs-mdx/runtime/macro";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from "fumadocs-ui/layouts/docs/page";
import { mdxComponents } from "@/components/mdx";

// Fumadocs marks a code block's button as checked only after its clipboard
// write resolves. Classify the public example locally, never read the clipboard.
function docsCopy(code: string): CopyDetails | undefined {
  const source = "docs";
  if (code === setupPrompt.trim()) return { source, type: "setup" };
  if (code === "npm install -g everyapp") return { source, type: "cli" };
  if (code === "everyapp setup") return { source, type: "gateway" };
  const installs = code
    .split("\n")
    .map(
      (line) =>
        line.match(
          /^everyapp install https:\/\/github\.com\/(every-app\/[\w.-]+)$/,
        )?.[1],
    );
  if (installs.every(Boolean))
    return {
      source,
      type: "install",
      app: installs.length === 1 ? installs[0] : "starter_apps",
    };
  if (
    window.location.pathname === "/docs/create-an-app" &&
    (code.startsWith("everyapp create ") ||
      code.startsWith("Turn this into a shared todo list"))
  )
    return { source, type: "build" };
}

function observeCopies(body: HTMLDivElement | null) {
  if (!body) return;
  const observer = new MutationObserver((records) => {
    for (const { target } of records) {
      if (
        !(target instanceof HTMLButtonElement) ||
        !target.hasAttribute("data-checked")
      )
        continue;
      const code = target.closest("figure")?.querySelector("pre")?.textContent;
      const details = code && docsCopy(code.trim());
      if (details) track("prompt_or_command_copied", details);
    }
  });
  observer.observe(body, { subtree: true, attributeFilter: ["data-checked"] });
  return () => observer.disconnect();
}

export function DocsArticle({
  entry,
  actions,
}: {
  entry: MacroAsyncDocEntry<PageData>;
  actions?: ReactNode;
}) {
  const { toc } = use(entry.load());
  const MDX = entry.body;

  return (
    <DocsPage toc={toc}>
      <DocsTitle>{entry.title}</DocsTitle>
      <DocsDescription>{entry.description}</DocsDescription>
      <DocsBody ref={observeCopies}>
        <MDX components={mdxComponents} />
      </DocsBody>
      {/* Page tools (copy as Markdown) sit under the article, out of the reader's way. */}
      {actions}
    </DocsPage>
  );
}
