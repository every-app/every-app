import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const gateway = fileURLToPath(new URL("../every-app-gateway", import.meta.url));

// A static SPA. Use the Gateway's visual components and assets, but never its
// router, worker, service worker, auth client or app prefetching.
const headers = {
  "Permissions-Policy":
    "camera=(), microphone=(), display-capture=(), geolocation=()",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export default defineConfig({
  publicDir: gateway + "/public",
  resolve: { alias: { "@": gateway + "/src" }, dedupe: ["react", "react-dom"] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "demo-static-policy",
      apply: "build",
      buildStart() {
        for (const product of [
          "OpenSEO",
          "OpenAnalytics",
          "OpenMail",
          "OpenCRM",
        ]) {
          const fileName = "licenses/" + product + ".txt";
          this.emitFile({
            type: "asset",
            fileName,
            source: readFileSync(new URL(fileName, import.meta.url)),
          });
        }
      },
      transformIndexHtml() {
        return [
          {
            tag: "meta",
            attrs: {
              "http-equiv": "Content-Security-Policy",
              content:
                "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src https://analytics.everyapp.team/collect; base-uri 'none'; form-action 'none'",
            },
            injectTo: "head-prepend" as const,
          },
        ];
      },
    },
  ],
  build: {
    rollupOptions: {
      output: {
        // Cache the UI libraries across demo updates. All chunks are local
        // and loaded up front so switching apps also works offline.
        manualChunks(id) {
          if (!id.includes("/node_modules/")) return;
          if (id.includes("/@phosphor-icons/")) return "icons";
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id))
            return "react";
          return "ui";
        },
      },
    },
  },
  server: { host: "127.0.0.1", port: 4822, strictPort: true, headers },
  preview: { host: "127.0.0.1", port: 4821, strictPort: true, headers },
});
