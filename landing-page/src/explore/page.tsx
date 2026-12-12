import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { PublicLayout } from "@/home/layout";
import type { Listing } from "./catalog";
import { Browse } from "./browse";
import { Publishing } from "./publish";
import { Admin } from "./admin";
import "./explore.css";

type Props = {
  items: Listing[];
  selected?: Listing;
  path: string;
  canSubmit: boolean;
};

export function ExplorePage({ items, selected, path, canSubmit }: Props) {
  if (selected || path === "" || path === "community" || path === "skills") {
    return (
      <Browse
        items={items}
        canSubmit={canSubmit}
        selected={selected}
        tab={path === "skills" || path === "community" ? path : "apps"}
      />
    );
  }
  return (
    <PublicLayout>
      <div className="frame market xp">
        <a className="market-back" href="/explore">
          <ArrowLeft size={16} /> Back to Explore
        </a>
        {path === "admin" ? (
          <Admin />
        ) : path === "submit" && !canSubmit ? (
          <div className="xp-form">
            <h1>Share an app</h1>
            <p className="market-lead">
              Open a pull request on GitHub to suggest an app. Include a link to
              its public repository, what it does and what people need to run
              it.
            </p>
            <div className="xp-actions">
              <a
                className="solid"
                href="https://github.com/every-app/awesome-every-app#share-your-app"
              >
                See how to share on GitHub{" "}
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            </div>
          </div>
        ) : (
          <Publishing items={items} status={path === "status"} />
        )}
      </div>
    </PublicLayout>
  );
}
