import { byEveryApp, type Listing } from "./catalog";
import { starterFor } from "../home/apps";
import { Print } from "../home/print";
import {
  BookOpen,
  Boxes,
  Files,
  GitFork,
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
  "skills/every-app-mvp": Boxes,
  "skills/port-oss": GitFork,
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
