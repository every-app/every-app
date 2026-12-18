import { byEveryApp, type Listing } from "./catalog";
import { starterFor } from "../home/apps";
import { Print } from "../home/print";
import {
  BookOpen,
  Boxes,
  Files,
  MessagesSquare,
  Radar,
  ScanSearch,
  Wrench,
} from "lucide-react";
export function byline(item: Listing) {
  return byEveryApp(item)
    ? "EveryApp"
    : "Community · " + item.repo.split("/")[0];
}
const skillIcons: Record<string, typeof BookOpen> = {
  "skills/port-to-every-app": Boxes,
  "skills/reverse-engineer-seo": Radar,
  "skills/keyword-gap": ScanSearch,
  "skills/free-tool": Wrench,
  "skills/money-pages": Files,
  "skills/customer-keywords": MessagesSquare,
};
export function Emblem({ item }: { item: Listing }) {
  const starter = starterFor(item);
  const Icon = Object.hasOwn(skillIcons, item.folder)
    ? skillIcons[item.folder]
    : BookOpen;
  return (
    <span className="market-mark" aria-hidden="true">
      {item.kind === "apps" ? (
        <Print id={starter?.id} />
      ) : (
        <Icon className="skill-symbol" size={34} strokeWidth={1.45} />
      )}
    </span>
  );
}

export function Summary({
  item,
  privateImage = false,
}: {
  item: Listing;
  privateImage?: boolean;
}) {
  return (
    <>
      <div className="xp-identity">
        <Emblem item={item} />
        <div>
          <h2>{item.name}</h2>
          <small>
            {item.category} · {byline(item)}
          </small>
        </div>
      </div>
      <p className="market-lead">{item.description}</p>
      {item.image && (
        <img
          className="xp-shot"
          alt={item.name + " screenshot"}
          src={
            item.image.startsWith("data:image/webp;")
              ? item.image
              : (privateImage
                  ? "/explore/admin/images/"
                  : "/api/explore/images/") + item.image
          }
        />
      )}
      <h3>What you’ll need</h3>
      <p>{item.needs}</p>
      {item.example && (
        <>
          <h3>Try asking your agent</h3>
          <p>{item.example}</p>
        </>
      )}
      {item.version && (
        <small>
          Source at submission ·{" "}
          {item.kind === "skills" ? item.version.slice(0, 8) : item.version}
        </small>
      )}
    </>
  );
}
