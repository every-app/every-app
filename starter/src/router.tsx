import { createRouter, ErrorComponent } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    // The page scrolls inside the frame (AppShell), not in the window.
    scrollToTopSelectors: ["#page"],
    // A page that fails shows its error inside the frame, "All apps" included.
    defaultErrorComponent: ErrorComponent,
  });
}
