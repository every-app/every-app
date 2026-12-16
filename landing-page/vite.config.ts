import react from "@vitejs/plugin-react";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";
import tsConfigPaths from "vite-tsconfig-paths";
import tailwindcss from "@tailwindcss/vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";

export default defineConfig({
  // Prebundle the docs with their own Lucide icons so dev hydration matches SSR.
  optimizeDeps: {
    include: [
      "fumadocs-ui/layouts/docs",
      "fumadocs-ui/layouts/docs/page",
      "fumadocs-ui/layouts/home",
      "fumadocs-ui/mdx",
      "fumadocs-ui/provider/base",
      "fumadocs-ui/provider/tanstack",
    ],
  },
  server: {
    port: 4321,
  },
  ssr: {
    resolve: {
      conditions: ["worker", "import", "module", "default"],
    },
  },
  plugins: [
    fumadocsMdx(),
    tailwindcss(),
    tsConfigPaths({
      projects: ["./tsconfig.json"],
    }),
    cloudflare({
      viteEnvironment: { name: "ssr" },
    }),
    tanstackStart({
      prerender: {
        enabled: true,
        filter: ({ path }) => !path.startsWith("/explore"),
      },
    }),
    react(),
  ],
});
