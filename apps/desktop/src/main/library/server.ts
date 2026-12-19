// The recorder's way into the library on this Mac. The helper posts a recording's transcript over
// HTTP (it is built to post to a Scribe), so while no Gateway is connected main listens on
// 127.0.0.1 at a random port for exactly what the helper sends: a meeting's segments and its
// finish. Everything else goes through main (api.ts `libraryFetch`) and isn't served here.
// Nothing else can use it: a bearer token made at each launch, and a browser (an Origin header)
// or another Host is refused, as on the speech model's server. No Electron import (tested).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { ApiAnswer } from "./api";

/** A post of 500 segments of 10,000 characters is under this; nothing larger is read. */
const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** The only calls the recorder makes: POST .../segments and POST .../finish. */
const RECORDER_ROUTE = /^api\/v1\/meetings\/[A-Za-z0-9_-]{1,128}\/(segments|finish)$/;

function send(res: ServerResponse, a: ApiAnswer, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(a.body);
  res.writeHead(a.status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text), ...extra });
  res.end(text);
}

export class RecorderServer {
  private server?: Server;
  private starting?: Promise<string>;
  /** What the helper sends as its bearer token. */
  readonly token = randomBytes(32).toString("base64url");
  private port = 0;

  constructor(
    private readonly answer: (method: string, path: string, query: URLSearchParams, body: unknown) => ApiAnswer,
    private readonly log: (line: string) => void = () => {},
  ) {}

  /** `http://127.0.0.1:<port>` once it listens (`start`). */
  get url(): string | undefined {
    return this.server ? `http://127.0.0.1:${this.port}` : undefined;
  }

  /** Starts listening (once; later calls resolve to the same address). */
  start(): Promise<string> {
    this.starting ??= new Promise<string>((resolve, reject) => {
      const server = createServer((req, res) => void this.handle(req, res));
      server.requestTimeout = 60_000;
      server.headersTimeout = 30_000;
      server.once("error", (error) => {
        this.starting = undefined;
        reject(error);
      });
      server.listen(0, "127.0.0.1", () => {
        this.server = server;
        this.port = (server.address() as AddressInfo).port;
        this.log(`library: the recorder's server is listening on 127.0.0.1:${this.port}`);
        resolve(this.url!);
      });
    });
    return this.starting;
  }

  private authorized(req: IncomingMessage): boolean {
    const match = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
    if (!match) return false;
    const given = Buffer.from(match[1]!);
    const expected = Buffer.from(this.token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      // A web page can reach 127.0.0.1 too: refuse anything a browser sends, and DNS rebinding.
      const host = (req.headers.host ?? "").toLowerCase();
      if (req.headers.origin !== undefined || (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`)) {
        req.resume();
        return send(res, { status: 403, body: { error: "forbidden" } });
      }
      if (!this.authorized(req)) {
        req.resume();
        return send(res, { status: 401, body: { error: "unauthenticated" } }, { "WWW-Authenticate": "Bearer" });
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = url.pathname.replace(/^\/+/, "");
      if (req.method !== "POST" || !RECORDER_ROUTE.test(path)) {
        req.resume();
        return send(res, { status: 404, body: { error: "not_found" } });
      }
      const declared = Number(req.headers["content-length"] ?? NaN);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        req.resume();
        return send(res, { status: 413, body: { error: "too_large" } });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) return send(res, { status: 413, body: { error: "too_large" } }, { Connection: "close" });
        chunks.push(chunk as Buffer);
      }
      let body: unknown;
      if (size > 0) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          return send(res, { status: 400, body: { error: "invalid_json" } });
        }
      }
      return send(res, this.answer("POST", path, url.searchParams, body));
    } catch (error) {
      this.log(`library: the recorder's server failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) send(res, { status: 500, body: { error: "internal_error" } });
      else res.destroy();
    }
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    this.starting = undefined;
    if (!server) return;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
