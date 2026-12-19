import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = require(
  require.resolve("miniflare", { paths: [require.resolve("wrangler")] }),
);

export function testWorker(t, bindings, remote) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        "index.js",
        ...readdirSync("dist/server/assets")
          .filter((x) => x.endsWith(".js"))
          .map((x) => "assets/" + x),
      ].map((path) => ({ type: "ESModule", path: "dist/server/" + path })),
      compatibilityDate: "2026-02-19",
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: { EXPLORE: { className: "Explore", useSQLite: true } },
      bindings,
      outboundService: remote,
    }),
  );
  t.after(() => mf.dispose());
  return mf;
}
