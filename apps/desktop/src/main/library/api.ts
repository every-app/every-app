// The library on this Mac behind Scribe's /api/v1 (src/shared/contract.ts), so the rest of the app
// talks to it as it talks to a Scribe: main's ApiClient through `libraryFetch` (no socket), the
// recorder through the loopback server (server.ts). Bodies are checked as the contract's schemas
// check them. What needs a Gateway answers 403 `needs_gateway`, with a sentence for the person.
// Electron-free (tested).

import type { Fetch } from "../auth/oauth";
import type { ApiError, Segment } from "@shared/contract";
import { Library, searchWords, THIS_MAC } from "./library";

/** The library's address as the app names it: its copy, and what a recording couldn't save, are
 * kept under it. Nothing listens there; `libraryFetch` answers. */
export const LIBRARY_URL = "http://this-mac.invalid";

export interface ApiAnswer {
  status: number;
  body: unknown;
}

const ok = (body: unknown, status = 200): ApiAnswer => ({ status, body });
const refuse = (status: number, error: string, message?: string): ApiAnswer => ({ status, body: { error, ...(message ? { message } : {}) } satisfies ApiError });
const notFound = () => refuse(404, "not_found");
const invalid = (message: string) => refuse(400, "invalid_body", message);
const needsGateway = (what: string) => refuse(403, "needs_gateway", `${what} needs an Every App Gateway. Connect one in Settings.`);

/** No calendar here: the card says a Gateway brings one (`this_mac` is this library's own reason,
 * beside the ones a Scribe gives). */
const NO_CALENDAR = { available: false, reason: "this_mac" } as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
/** Only these keys, as the contract's strict schemas. */
const only = (o: Obj, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const text = (v: unknown, max: number, min = 0): v is string => typeof v === "string" && v.length >= min && v.length <= max;
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isoDate = (v: unknown): v is string => typeof v === "string" && v.length <= 64 && !Number.isNaN(Date.parse(v));

/** The most segments one post takes, as Scribe's. */
export const MAX_SEGMENTS_PER_POST = 500;

function segmentsOf(body: unknown): Segment[] | string {
  const list = Array.isArray(body) ? body : isObj(body) && only(body, ["segments"]) ? body.segments : undefined;
  if (!Array.isArray(list) || list.length === 0) return "Send { segments: [...] } with at least one segment.";
  if (list.length > MAX_SEGMENTS_PER_POST) return `At most ${MAX_SEGMENTS_PER_POST} segments per request; send the rest in another.`;
  const out: Segment[] = [];
  for (const s of list) {
    if (!isObj(s) || !only(s, ["seq", "startedMs", "endedMs", "speaker", "text"])) return "A segment has fields this doesn't take.";
    if (!count(s.seq) || !count(s.startedMs) || !count(s.endedMs) || !text(s.text, 10_000)) return "A segment needs seq, startedMs, endedMs and text.";
    if (s.speaker !== undefined && s.speaker !== null && s.speaker !== "me" && s.speaker !== "them") return "A segment's speaker is me, them or null.";
    out.push({ seq: s.seq, startedMs: s.startedMs, endedMs: s.endedMs, speaker: (s.speaker as Segment["speaker"]) ?? null, text: s.text });
  }
  return out;
}

const ID = "([A-Za-z0-9_-]{1,128})";

type Handler = (ids: string[], body: unknown, query: URLSearchParams) => ApiAnswer;

/** Every route of the library, by method and path (without the leading slash). */
export function libraryRoutes(library: Library): [string, RegExp, Handler][] {
  const me = () => ({ user: { id: THIS_MAC, email: "", orgName: null }, calendar: NO_CALENDAR, google: { connected: false, connectUrl: null } });
  return [
    ["GET", /^api\/v1\/me$/, () => ok(me())],
    ["GET", /^api\/v1\/sync$/, (_, __, query) => {
      const all = library.snapshot();
      return ok(query.get("have") === all.version ? { version: all.version, unchanged: true } : all);
    }],
    ["GET", /^api\/v1\/calendar\/upcoming$/, () => ok({ events: [], connected: false, connectUrl: null, calendar: NO_CALENDAR })],
    ["GET", /^api\/v1\/search$/, (_, __, query) => {
      const q = query.get("q") ?? "";
      if (q.length > 200 || searchWords(q).length === 0) return refuse(400, "invalid_query");
      const limit = Number(query.get("limit") ?? 20);
      return ok({ results: library.search(q, Number.isInteger(limit) && limit >= 1 && limit <= 50 ? limit : 20), nextCursor: null });
    }],
    ["GET", /^api\/v1\/settings$/, () => ok({ settings: library.settings() })],
    // The one template is the default already: there is nothing to change.
    ["PATCH", /^api\/v1\/settings$/, () => ok({ settings: library.settings() })],
    ["GET", /^api\/v1\/meetings$/, (_, __, query) =>
      ok({ meetings: library.listMeetings({ folderId: query.get("folderId") ?? undefined, shared: query.get("shared") === "true" }), nextCursor: null })],
    ["POST", /^api\/v1\/meetings$/, (_, body) => {
      if (!isObj(body) || !only(body, ["title", "startsAt", "calendarEventId", "attendees"])) return invalid("A meeting takes title, startsAt, calendarEventId and attendees.");
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!text(title, 300, 1)) return invalid("A meeting needs a title of at most 300 characters.");
      if (body.startsAt !== undefined && !isoDate(body.startsAt)) return invalid("startsAt is an ISO 8601 time.");
      if (body.calendarEventId !== undefined && !text(body.calendarEventId, 1024, 1)) return invalid("calendarEventId is a short string.");
      const attendees = body.attendees ?? [];
      if (!Array.isArray(attendees) || attendees.length > 200) return invalid("attendees is a list of at most 200.");
      const guests = [];
      for (const a of attendees) {
        if (!isObj(a)) return invalid("An attendee is an object.");
        const email = a.email ?? null;
        const name = a.name ?? null;
        if ((email !== null && !text(email, 320)) || (name !== null && !text(name, 200))) return invalid("An attendee's email and name are short strings.");
        guests.push({ email, name, self: a.self === true });
      }
      const row = library.createMeeting({ title, startsAt: body.startsAt as string | undefined, calendarEventId: body.calendarEventId as string | undefined, attendees: guests });
      return ok({ id: row.id, meeting: row }, 201);
    }],
    ["GET", new RegExp(`^api/v1/meetings/${ID}$`), ([id]) => {
      const meeting = library.getMeeting(id!);
      return meeting ? ok({ meeting }) : notFound();
    }],
    ["PATCH", new RegExp(`^api/v1/meetings/${ID}$`), ([id], body) => {
      if (!isObj(body) || !only(body, ["title", "visibility", "templateId"])) return invalid("A meeting's title, visibility or templateId can change.");
      if (body.visibility === "team") return needsGateway("Sharing a meeting with a team");
      if (body.visibility !== undefined && body.visibility !== "private") return invalid("visibility is private or team.");
      const current = library.getMeeting(id!);
      if (!current) return notFound();
      if (body.title === undefined) return ok({ meeting: current, rewriting: false });
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!text(title, 300, 1)) return invalid("A meeting needs a title of at most 300 characters.");
      const meeting = library.retitle(id!, title);
      return meeting ? ok({ meeting, rewriting: false }) : notFound();
    }],
    ["DELETE", new RegExp(`^api/v1/meetings/${ID}$`), ([id]) => (library.deleteMeeting(id!) ? ok({ ok: true }) : notFound())],
    ["PUT", new RegExp(`^api/v1/meetings/${ID}/jottings$`), ([id], body) => {
      if (!isObj(body) || !only(body, ["markdown", "updatedAt"]) || !text(body.markdown, 200_000)) return invalid("Jottings are markdown of at most 200,000 characters.");
      if (body.updatedAt !== undefined && !isoDate(body.updatedAt)) return invalid("updatedAt is an ISO 8601 time.");
      const saved = library.saveJottings(id!, { markdown: body.markdown, updatedAt: body.updatedAt as string | undefined });
      return saved ? ok(saved) : notFound();
    }],
    ["PUT", new RegExp(`^api/v1/meetings/${ID}/notes$`), ([id], body) => {
      if (!isObj(body) || !only(body, ["markdown"]) || !text(body.markdown, 200_000)) return invalid("Notes are markdown of at most 200,000 characters.");
      const notes = library.editNotes(id!, body.markdown);
      if (notes === "busy") return refuse(409, "busy");
      return notes ? ok({ notes }) : notFound();
    }],
    ["POST", new RegExp(`^api/v1/meetings/${ID}/share$`), () => needsGateway("A public link")],
    ["DELETE", new RegExp(`^api/v1/meetings/${ID}/share/${ID}$`), () => ok({ ok: true })],
    ["POST", new RegExp(`^api/v1/meetings/${ID}/segments$`), ([id], body) => {
      const segments = segmentsOf(body);
      if (typeof segments === "string") return invalid(segments);
      return library.appendSegments(id!, segments) ? ok({ ok: true }) : notFound();
    }],
    ["POST", new RegExp(`^api/v1/meetings/${ID}/finish$`), ([id]) => {
      const meeting = library.finishMeeting(id!);
      return meeting ? ok({ meeting }) : notFound();
    }],
    ["GET", /^api\/v1\/folders$/, () => ok({ folders: library.listFolders() })],
    ["POST", /^api\/v1\/folders$/, (_, body) => {
      if (!isObj(body) || !only(body, ["name", "space"])) return invalid("A folder takes a name and a space.");
      if (body.space === "team") return needsGateway("A team folder");
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (body.space !== "private" || !text(name, 80, 1)) return invalid("A folder needs a name of at most 80 characters.");
      return ok({ folder: library.createFolder(name) }, 201);
    }],
    ["PATCH", new RegExp(`^api/v1/folders/${ID}$`), ([id], body) => {
      if (!isObj(body) || !only(body, ["name", "defaultTemplateId"])) return invalid("A folder's name can change.");
      const name = body.name === undefined ? undefined : typeof body.name === "string" ? body.name.trim() : "";
      if (name !== undefined && !text(name, 80, 1)) return invalid("A folder needs a name of at most 80 characters.");
      const folder = library.renameFolder(id!, name);
      return folder ? ok({ folder }) : notFound();
    }],
    ["DELETE", new RegExp(`^api/v1/folders/${ID}$`), ([id]) => (library.deleteFolder(id!) ? ok({ ok: true }) : notFound())],
    ["PUT", new RegExp(`^api/v1/folders/${ID}/meetings/${ID}$`), ([folderId, meetingId]) =>
      library.fileMeeting(folderId!, meetingId!) ? ok({ shared: false }) : notFound()],
    ["DELETE", new RegExp(`^api/v1/folders/${ID}/meetings/${ID}$`), ([folderId, meetingId]) => {
      library.unfileMeeting(folderId!, meetingId!);
      return ok({ ok: true });
    }],
    ["GET", /^api\/v1\/templates$/, () => ok({ templates: library.templates(), defaultTemplateId: library.settings().defaultTemplateId })],
    ["GET", new RegExp(`^api/v1/templates/${ID}$`), ([id]) => {
      const template = library.templates().find((t) => t.id === id);
      return template ? ok({ template }) : notFound();
    }],
    ["POST", /^api\/v1\/templates$/, () => needsGateway("A template for written notes")],
    ["PATCH", new RegExp(`^api/v1/templates/${ID}$`), () => needsGateway("A template for written notes")],
    ["DELETE", new RegExp(`^api/v1/templates/${ID}$`), () => needsGateway("A template for written notes")],
    ["POST", new RegExp(`^api/v1/templates/${ID}/duplicate$`), () => needsGateway("A template for written notes")],
  ];
}

/** One call. `path` is without the leading slash, as ApiClient and the routes write it. */
export function answer(routes: [string, RegExp, Handler][], log: (line: string) => void, method: string, path: string, query: URLSearchParams, body: unknown): ApiAnswer {
  for (const [m, re, handle] of routes) {
    if (m !== method) continue;
    const match = re.exec(path);
    if (!match) continue;
    try {
      return handle(match.slice(1), body, query);
    } catch (error) {
      log(`library: ${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
      return refuse(500, "internal_error", "The library on this Mac couldn't do that.");
    }
  }
  return notFound();
}

/**
 * `fetch` for main's ApiClient: the same routes, answered in this process. Nothing leaves the Mac
 * and there is no token to check (the caller is main itself).
 */
export function libraryFetch(library: Library, log: (line: string) => void = () => {}): Fetch {
  const routes = libraryRoutes(library);
  return (async (input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    let body: unknown;
    if (typeof init?.body === "string" && init.body) {
      try {
        body = JSON.parse(init.body);
      } catch {
        return json(refuse(400, "invalid_json"));
      }
    }
    return json(answer(routes, log, (init?.method ?? "GET").toUpperCase(), url.pathname.replace(/^\/+/, ""), url.searchParams, body));
  }) as Fetch;
}

const json = (a: ApiAnswer) => new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
