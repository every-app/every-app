import { useSyncExternalStore } from "react";
import { products, type AppId } from "./data/model";

// Hashes make every detail view bookmarkable on a plain static host. Only
// internal fragment links are generated, even for the search and draft views.
export function go(path: string, replace = false) {
  const href = "#/" + path.replace(/^\/+/, "");
  if (replace) {
    history.replaceState(null, "", href);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else location.hash = href;
}
export function linkTo(path: string) {
  return "#/" + path;
}
function subscribe(fn: () => void) {
  window.addEventListener("hashchange", fn);
  return () => window.removeEventListener("hashchange", fn);
}
export function useRoute() {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  const [path, search] = hash.replace(/^#\/?/, "").split("?");
  const [area, part, id] = path.split("/");
  const app = Object.hasOwn(products, area) ? (area as AppId) : null;
  const page = app ? part || products[app].home : area || "home";
  const query = new URLSearchParams(search);
  function setQuery(
    values: Record<string, string | undefined>,
    replace = true,
  ) {
    const next = new URLSearchParams(query);
    Object.entries(values).forEach(([key, value]) =>
      value ? next.set(key, value) : next.delete(key),
    );
    go(path + (next.size ? "?" + next : ""), replace);
  }
  return { path, app, page, id, part, query, setQuery };
}
export type Route = ReturnType<typeof useRoute>;
