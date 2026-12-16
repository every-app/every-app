// The private preview feed (docs/preview.md): updates/index.ts, the public feed's Worker, served on
// 127.0.0.1 over a folder instead of R2, for the channel "mac-preview" only. Nothing outside this Mac
// can reach it. scripts/preview-mac.mjs installs it as a launchd agent with a copy of both files, so
// it never depends on a checkout.
//
//   node local-server.mjs <feed folder> [port]     serves <feed folder>/mac-preview/* at
//                                                  http://127.0.0.1:<port>/mac-preview/
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { handle } from "./index.ts";

export const PREVIEW_CHANNEL = "mac-preview";
export const DEFAULT_PORT = 47823;

/** The R2 slice updates/index.ts reads, over a folder (keys are `<channel>/<file>`; keyFor has
 * already refused anything with a slash or `..` in the file name). */
export function folderBucket(root) {
  const head = async (key) => {
    try {
      const s = statSync(join(root, key));
      if (!s.isFile()) return null;
      return { size: s.size, httpEtag: `"${s.size.toString(16)}-${Math.floor(s.mtimeMs).toString(16)}"`, uploaded: s.mtime };
    } catch {
      return null;
    }
  };
  return {
    head,
    async get(key, options) {
      const object = await head(key);
      if (!object) return null;
      const range = options?.range ? { start: options.range.offset, end: options.range.offset + options.range.length - 1 } : {};
      return { ...object, body: Readable.toWeb(createReadStream(join(root, key), range)) };
    },
  };
}

export function startServer(root, port = DEFAULT_PORT, host = "127.0.0.1") {
  const env = { UPDATES: folderBucket(root) };
  const channels = new Set([PREVIEW_CHANNEL]);
  const server = createServer(async (req, res) => {
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
      const response = await handle(new Request(`http://${host}:${port}${req.url}`, { method: req.method, headers }), env, channels);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body || req.method === "HEAD") return void res.end();
      Readable.fromWeb(response.body).on("error", () => res.destroy()).pipe(res);
    } catch (error) {
      res.writeHead(500, { "content-type": "text/plain" }).end(String(error));
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, port] = process.argv.slice(2);
  if (!root) {
    console.error("usage: node local-server.mjs <feed folder> [port]");
    process.exit(2);
  }
  const server = await startServer(root, port ? Number(port) : DEFAULT_PORT);
  const { port: bound } = server.address();
  console.log(`${new Date().toISOString()} preview feed: http://127.0.0.1:${bound}/${PREVIEW_CHANNEL}/ from ${root}`);
}
