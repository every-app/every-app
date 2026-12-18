// An OpenAI-compatible transcription server on this Mac, for the helper (a meeting's audio, the
// same way it talks to a person's own server) and for dictation: `POST /v1/audio/transcriptions`
// and `GET /v1/models`, on 127.0.0.1 at a random port, with a bearer token made at each launch.
// Nothing else can use it: no token, a browser (an Origin header) or another Host is refused.
// The audio stays in memory and goes only to the engine. No Electron import (tested).

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { AudioFormatError, wavToEnginePcm } from "./wav";
import { EngineBusyError, type LocalTranscript, type TranscribeOptions } from "./engine";

/** OpenAI's own upload limit. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface ServerBackend {
  /** Model ids that are on this Mac and can be used now. */
  readyModels(): string[];
  transcribe(modelId: string, pcm: Float32Array, options: TranscribeOptions): Promise<LocalTranscript>;
}

/** What the helper and dictation are given: the same shape as a person's own server. */
export interface LocalServerAddress {
  /** `http://127.0.0.1:<port>/v1`. */
  baseUrl: string;
  apiKey: string;
}

/** The client's mistake (4xx); anything else is answered 500, which the helper retries. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

function send(res: ServerResponse, status: number, body: unknown, contentType = "application/json"): void {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": `${contentType}; charset=utf-8`, "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, message: string, code: string, extra: Record<string, string> = {}): void {
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  send(res, status, { error: { message, type: status >= 500 ? "server_error" : "invalid_request_error", code } });
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] ?? NaN);
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, "The audio is larger than 25 MB.", "file_too_large");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "The audio is larger than 25 MB.", "file_too_large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export class LocalTranscriptionServer {
  private server?: Server;
  private starting?: Promise<LocalServerAddress>;
  private readonly token = randomBytes(32).toString("base64url");
  private port = 0;

  constructor(
    private readonly backend: ServerBackend,
    private readonly log: (line: string) => void = () => {},
  ) {}

  /** Starts listening (once; later calls return the same address). */
  start(): Promise<LocalServerAddress> {
    this.starting ??= new Promise<LocalServerAddress>((resolve, reject) => {
      const server = createServer((req, res) => void this.handle(req, res));
      // Slow-loris and idle sockets: a chunk takes seconds to send, never minutes.
      server.requestTimeout = 120_000;
      server.headersTimeout = 30_000;
      server.once("error", (error) => {
        this.starting = undefined;
        reject(error);
      });
      server.listen(0, "127.0.0.1", () => {
        this.server = server;
        this.port = (server.address() as AddressInfo).port;
        this.log(`local transcription server listening on 127.0.0.1:${this.port}`);
        resolve(this.address);
      });
    });
    return this.starting;
  }

  private get address(): LocalServerAddress {
    return { baseUrl: `http://127.0.0.1:${this.port}/v1`, apiKey: this.token };
  }

  private authorized(req: IncomingMessage): boolean {
    const header = req.headers.authorization ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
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
        return sendError(res, 403, "Refused.", "forbidden");
      }
      if (!this.authorized(req)) {
        req.resume();
        return sendError(res, 401, "Missing or wrong API key.", "invalid_api_key", { "WWW-Authenticate": "Bearer" });
      }
      const path = (req.url ?? "/").split("?")[0]!.replace(/\/+$/, "");
      if (req.method === "GET" && path === "/v1/models") {
        req.resume();
        return send(res, 200, { object: "list", data: this.backend.readyModels().map((id) => ({ id, object: "model", owned_by: "this-mac" })) });
      }
      if (path === "/v1/audio/transcriptions") {
        if (req.method !== "POST") {
          req.resume();
          return sendError(res, 405, "Use POST.", "method_not_allowed", { Allow: "POST" });
        }
        return await this.transcribe(req, res);
      }
      req.resume();
      return sendError(res, 404, "Not found.", "not_found");
    } catch (error) {
      if (error instanceof HttpError) return sendError(res, error.status, error.message, error.code);
      if (error instanceof EngineBusyError) return sendError(res, 503, error.message, "busy", { "Retry-After": "5" });
      this.log(`local transcription server: ${(error as Error).message}`);
      return sendError(res, 500, (error as Error).message || "Transcription on this Mac failed.", "engine_error");
    }
  }

  private async transcribe(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const contentType = req.headers["content-type"] ?? "";
    if (!/^multipart\/form-data\b/i.test(contentType)) {
      req.resume();
      throw new HttpError(400, "Send multipart/form-data with `file` and `model`, as OpenAI's API takes it.", "invalid_request");
    }
    const body = await readBody(req, MAX_UPLOAD_BYTES);
    let form: FormData;
    try {
      form = await new Response(body, { headers: { "content-type": contentType } }).formData();
    } catch {
      throw new HttpError(400, "The form couldn't be read.", "invalid_request");
    }
    const file = form.get("file");
    const model = form.get("model");
    if (!(file instanceof Blob)) throw new HttpError(400, "No `file` in the request.", "invalid_request");
    if (typeof model !== "string" || !model) throw new HttpError(400, "No `model` in the request.", "invalid_request");
    if (!this.backend.readyModels().includes(model)) {
      throw new HttpError(404, `The model “${model}” isn't downloaded on this Mac. Download it in Settings → Speech to text.`, "model_not_found");
    }
    const format = (form.get("response_format") as string | null) ?? "json";
    if (!["json", "text", "verbose_json"].includes(format)) throw new HttpError(400, `response_format ${format} isn't supported; use json, text or verbose_json.`, "invalid_request");
    let pcm: Float32Array;
    try {
      pcm = wavToEnginePcm(new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      if (error instanceof AudioFormatError) throw new HttpError(400, error.message, "invalid_audio");
      throw error;
    }
    const language = form.get("language");
    const prompt = form.get("prompt");
    const result = await this.backend.transcribe(model, pcm, {
      ...(typeof language === "string" && language ? { language } : {}),
      ...(typeof prompt === "string" && prompt ? { prompt: prompt.slice(0, 2000) } : {}),
    });
    if (format === "text") return send(res, 200, result.text, "text/plain");
    if (format === "verbose_json") {
      return send(res, 200, { task: "transcribe", language: result.language, duration: pcm.length / 16000, text: result.text, segments: [] });
    }
    return send(res, 200, { text: result.text });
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
