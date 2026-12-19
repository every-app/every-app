// The library on this Mac: meetings, their transcripts, the person's own notes and folders, in one
// SQLite file under userData/library. It is what the app uses when no Gateway is connected, and it
// answers in the shapes of Scribe's /api/v1 (src/shared/contract.ts), so the window and the
// recorder work as they do against a Scribe (api.ts routes the calls here).
//
// Unlike the window's local copy (src/main/localStore), this is the only copy there is: nothing
// here is deleted on a sign-in or a sign-out, and a file that can't be read is set aside, never
// removed. One person, one Mac: everything is private and the reader's own. What needs other
// people or a model (sharing, team folders, a calendar, notes written from the transcript) isn't
// here; the routes say so. Electron-free (tested).

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  Attendee,
  CreateMeetingInput,
  Folder,
  FolderWithCount,
  Jottings,
  MeetingDetail,
  MeetingRow,
  MeetingStatus,
  Notes,
  SaveJottingsInput,
  SearchField,
  SearchResult,
  Segment,
  Settings,
  SpeakerLabels,
  SyncMeetingRow,
  SyncSnapshot,
  Template,
} from "@shared/contract";

/** Who every row belongs to. Never shown. */
export const THIS_MAC = "this-mac";

/** The one template, so a meeting's page has one to name. Notes aren't written from it here. */
export const LOCAL_TEMPLATE: Template = {
  id: "general",
  name: "General",
  instructions: "",
  builtIn: true,
  visibility: "private",
  mine: false,
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  status TEXT NOT NULL,
  calendar_event_id TEXT,
  attendees TEXT NOT NULL DEFAULT '[]',
  rev INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS meetings_by_start ON meetings (starts_at DESC, id DESC);
CREATE TABLE IF NOT EXISTS segments (
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  started_ms INTEGER NOT NULL,
  ended_ms INTEGER NOT NULL,
  speaker TEXT,
  text TEXT NOT NULL,
  PRIMARY KEY (meeting_id, seq)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS notes (
  meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
  markdown TEXT NOT NULL,
  model TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  edited_at TEXT
);
CREATE TABLE IF NOT EXISTS jottings (
  meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
  markdown TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folder_meetings (
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (folder_id, meeting_id)
) WITHOUT ROWID;
`;

interface MeetingRecord {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  status: string;
  attendees: string;
  rev: number;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("base64url").slice(0, 22);

/** One line, at most 80 characters, as Scribe cleans a guest's name. */
const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 80);

/** What to print for each side of the transcript: "Me", and the guests' names when the meeting has any. */
export function speakerLabels(attendees: Attendee[]): SpeakerLabels {
  const others = attendees
    .filter((a) => !a.self)
    .map((a) => cleanName(a.name ?? a.email ?? ""))
    .filter(Boolean);
  if (others.length === 0) return { me: "Me", them: "Them", guests: null };
  if (others.length === 1) return { me: "Me", them: others[0]!, guests: null };
  const named = others.slice(0, 2);
  const more = others.length - named.length;
  return { me: "Me", them: "Others", guests: more > 0 ? `With ${named.join(", ")} and ${more} more` : `With ${named.join(" and ")}` };
}

/** The words of a search, lower-cased. */
export const searchWords = (q: string) => q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where each word starts a word of `text`, or null when one of them doesn't. */
function wordHits(text: string, words: string[]): number[] | null {
  const lower = text.toLowerCase();
  const hits: number[] = [];
  for (const word of words) {
    const at = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}`, "u").exec(lower);
    if (!at) return null;
    hits.push(at.index + at[1]!.length);
  }
  return hits;
}

/** About 160 characters around the first match, with every word's place in it. */
function snippet(text: string, words: string[], hits: number[]): SearchResult["snippet"] {
  const first = Math.min(...hits);
  const from = Math.max(0, first - 40);
  const cut = text.slice(from, from + 160);
  const lead = from > 0 ? "…" : "";
  const excerpt = lead + cut + (from + 160 < text.length ? "…" : "");
  const low = excerpt.toLowerCase();
  const ranges: { start: number; end: number }[] = [];
  for (const word of words) {
    const at = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(word)}`, "u").exec(low);
    if (at) ranges.push({ start: at.index + at[1]!.length, end: at.index + at[1]!.length + word.length });
  }
  ranges.sort((a, b) => a.start - b.start);
  return { text: excerpt, ranges };
}

/** SQLite's "the file is damaged" (11) and "the file is not a database" (26), extended codes included. */
function damaged(error: unknown): boolean {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && [11, 26].includes(code & 0xff);
}

export class Library {
  private readonly db: DatabaseSync;
  /** The file found at the start wasn't a library SQLite can read: where it is kept now. */
  readonly setAside: string | undefined;

  /**
   * Opens the file (":memory:" in tests), making it and its folder on first use. A file that is
   * damaged or isn't a database is moved aside as `<name>.unreadable-<time>` and a new one
   * started: it may still be recoverable by hand, so it is never deleted. Any other failure (the
   * file is locked, can't be read, the disk is full) throws and leaves the file where it is: the
   * meetings in it are fine, and the next launch may open them.
   */
  constructor(
    file: string,
    private readonly log: (line: string) => void = () => {},
    private readonly now: () => Date = () => new Date(),
  ) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    let db: DatabaseSync;
    try {
      db = Library.open(file);
    } catch (error) {
      if (file === ":memory:" || !existsSync(file) || !damaged(error)) throw error;
      const aside = `${file}.unreadable-${this.now().getTime()}`;
      this.log(`library: couldn't open it (${error instanceof Error ? error.message : String(error)}); kept as ${aside}, starting a new one`);
      for (const suffix of ["", "-wal", "-shm"]) {
        if (existsSync(file + suffix)) renameSync(file + suffix, aside + suffix);
      }
      db = Library.open(file);
      this.setAside = aside;
    }
    this.db = db;
  }

  private static open(file: string): DatabaseSync {
    const db = new DatabaseSync(file);
    try {
      // FULL: this is the only copy, so a meeting that was saved survives a power cut.
      for (const pragma of ["journal_mode = WAL", "synchronous = FULL", "foreign_keys = ON"]) db.exec(`PRAGMA ${pragma}`);
      db.exec(SCHEMA);
    } catch (error) {
      db.close();
      throw error;
    }
    return db;
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // Already closed.
    }
  }

  // Plumbing

  private all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  private one<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  /** How many rows it changed. */
  private run(sql: string, ...params: SQLInputValue[]): number {
    return Number(this.db.prepare(sql).run(...params).changes);
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The work's own error is the one to report.
      }
      throw error;
    }
  }

  private iso(): string {
    return this.now().toISOString();
  }

  /** The meeting's page changed: the window's copy of it is asked for again (`SyncMeetingRow.version`). */
  private touch(id: string): void {
    this.run("UPDATE meetings SET rev = rev + 1 WHERE id = ?", id);
  }

  private toRow(m: MeetingRecord): MeetingRow {
    let attendees: unknown = [];
    try {
      attendees = JSON.parse(m.attendees);
    } catch {
      // Shown as none.
    }
    return {
      id: m.id,
      title: m.title,
      startsAt: m.starts_at,
      endsAt: m.ends_at,
      status: m.status as MeetingStatus,
      visibility: "private",
      ownerUserId: THIS_MAC,
      ownerEmail: null,
      attendeeCount: Array.isArray(attendees) ? attendees.length : 0,
      mine: true,
    };
  }

  private record(id: string): MeetingRecord | undefined {
    return this.one<MeetingRecord>("SELECT * FROM meetings WHERE id = ?", id);
  }

  // Meetings

  /** Newest first. `folderId`: the ones filed there. */
  listMeetings(query: { folderId?: string; shared?: boolean } = {}): MeetingRow[] {
    // Nothing is shared with this Mac.
    if (query.shared) return [];
    const rows = query.folderId
      ? this.all<MeetingRecord>(
          "SELECT m.* FROM meetings m JOIN folder_meetings f ON f.meeting_id = m.id WHERE f.folder_id = ? ORDER BY m.starts_at DESC, m.id DESC",
          query.folderId,
        )
      : this.all<MeetingRecord>("SELECT * FROM meetings ORDER BY starts_at DESC, id DESC");
    return rows.map((m) => this.toRow(m));
  }

  createMeeting(input: CreateMeetingInput): MeetingRow {
    const id = randomUUID();
    const attendees: Attendee[] = (input.attendees ?? []).map((a) => ({ email: a.email ?? null, name: a.name ?? null, self: !!a.self }));
    this.run(
      "INSERT INTO meetings (id, title, starts_at, status, calendar_event_id, attendees) VALUES (?, ?, ?, 'recording', ?, ?)",
      id,
      input.title,
      input.startsAt ?? this.iso(),
      input.calendarEventId ?? null,
      JSON.stringify(attendees),
    );
    return this.toRow(this.record(id)!);
  }

  getMeeting(id: string): MeetingDetail | null {
    const m = this.record(id);
    if (!m) return null;
    let attendees: Attendee[] = [];
    try {
      attendees = JSON.parse(m.attendees) as Attendee[];
    } catch {
      // Shown as none.
    }
    const segments = this.all<{ seq: number; started_ms: number; ended_ms: number; speaker: string | null; text: string }>(
      "SELECT seq, started_ms, ended_ms, speaker, text FROM segments WHERE meeting_id = ? ORDER BY seq",
      id,
    ).map((s): Segment => ({ seq: s.seq, startedMs: s.started_ms, endedMs: s.ended_ms, speaker: s.speaker === "me" || s.speaker === "them" ? s.speaker : null, text: s.text }));
    const folders = this.all<{ id: string; name: string }>(
      "SELECT f.id, f.name FROM folders f JOIN folder_meetings x ON x.folder_id = f.id WHERE x.meeting_id = ? ORDER BY x.added_at",
      id,
    ).map((f) => ({ ...f, space: "private" as const }));
    return {
      ...this.toRow(m),
      attendees,
      folders,
      template: { id: LOCAL_TEMPLATE.id, name: LOCAL_TEMPLATE.name, chosen: false },
      segments,
      speakers: speakerLabels(attendees),
      notes: this.notes(id),
      jottings: this.jottings(id),
      shareLinks: [],
    };
  }

  /** Only the title can change here. Null when there is no such meeting. */
  retitle(id: string, title: string): MeetingDetail | null {
    if (this.run("UPDATE meetings SET title = ?, rev = rev + 1 WHERE id = ?", title, id) === 0) return null;
    return this.getMeeting(id);
  }

  deleteMeeting(id: string): boolean {
    return this.run("DELETE FROM meetings WHERE id = ?", id) > 0;
  }

  /** A seq already stored is skipped, so a post can be sent again. False when there is no such meeting. */
  appendSegments(id: string, segments: Segment[]): boolean {
    const m = this.record(id);
    if (!m) return false;
    this.transaction(() => {
      const insert = this.db.prepare("INSERT OR IGNORE INTO segments (meeting_id, seq, started_ms, ended_ms, speaker, text) VALUES (?, ?, ?, ?, ?, ?)");
      for (const s of segments) insert.run(id, s.seq, s.startedMs, s.endedMs, s.speaker ?? null, s.text);
      // While it records the page is read live; a line that arrives after (replayed) is a change.
      if (m.status !== "recording") this.touch(id);
    });
    return true;
  }

  /**
   * The recording ended. Nothing writes notes from the transcript here, so the meeting is done at
   * once and what the person jotted down becomes its notes (theirs to edit). Null when the meeting
   * isn't recording (already finished, or gone).
   */
  finishMeeting(id: string): MeetingRow | null {
    return this.transaction(() => {
      const at = this.iso();
      if (this.run("UPDATE meetings SET status = 'done', ends_at = ?, rev = rev + 1 WHERE id = ? AND status = 'recording'", at, id) === 0) return null;
      const jotted = this.jottings(id)?.markdown.trim();
      if (jotted) {
        this.run("INSERT OR IGNORE INTO notes (meeting_id, markdown, model, generated_at) VALUES (?, ?, 'manual', ?)", id, jotted, at);
      }
      return this.toRow(this.record(id)!);
    });
  }

  private notes(id: string): Notes | null {
    const n = this.one<{ markdown: string; model: string; generated_at: string; edited_at: string | null }>(
      "SELECT markdown, model, generated_at, edited_at FROM notes WHERE meeting_id = ?",
      id,
    );
    return n ? { markdown: n.markdown, model: n.model, generatedAt: n.generated_at, editedAt: n.edited_at } : null;
  }

  private jottings(id: string): Jottings | null {
    const j = this.one<{ markdown: string; updated_at: string }>("SELECT markdown, updated_at FROM jottings WHERE meeting_id = ?", id);
    return j ? { markdown: j.markdown, updatedAt: j.updated_at } : null;
  }

  /** The newer text wins (`updatedAt` is when it was typed, never later than now). */
  saveJottings(id: string, input: SaveJottingsInput): { jottings: Jottings; applied: boolean } | null {
    if (!this.record(id)) return null;
    return this.transaction(() => {
      const now = this.now().getTime();
      const typed = input.updatedAt ? Date.parse(input.updatedAt) : now;
      const updatedAt = new Date(Math.min(Number.isNaN(typed) ? now : typed, now)).toISOString();
      const stored = this.jottings(id);
      if (!stored || stored.updatedAt <= updatedAt) {
        this.run(
          "INSERT INTO jottings (meeting_id, markdown, updated_at) VALUES (?, ?, ?) ON CONFLICT (meeting_id) DO UPDATE SET markdown = excluded.markdown, updated_at = excluded.updated_at",
          id,
          input.markdown,
          updatedAt,
        );
        if (!stored || stored.markdown !== input.markdown || stored.updatedAt !== updatedAt) this.touch(id);
        this.followJottings(id, stored?.markdown ?? "", input.markdown);
      }
      const after = this.jottings(id)!;
      return { jottings: after, applied: after.updatedAt === updatedAt && after.markdown === input.markdown };
    });
  }

  /**
   * The last words typed before Stop can be saved after it: the notes made from the notepad follow
   * it until the person edits them (from then on they are a text of their own).
   */
  private followJottings(id: string, before: string, after: string): void {
    if (this.record(id)?.status !== "done") return;
    const notes = this.notes(id);
    if (notes && (notes.model !== "manual" || notes.editedAt !== null || notes.markdown !== before.trim())) return;
    const text = after.trim();
    if (!text) this.run("DELETE FROM notes WHERE meeting_id = ?", id);
    else {
      this.run(
        "INSERT INTO notes (meeting_id, markdown, model, generated_at) VALUES (?, ?, 'manual', ?) ON CONFLICT (meeting_id) DO UPDATE SET markdown = excluded.markdown",
        id,
        text,
        this.iso(),
      );
    }
  }

  /** The person's own notes. "busy" while it records (jot in the notepad instead). */
  editNotes(id: string, markdown: string): Notes | "busy" | null {
    const m = this.record(id);
    if (!m) return null;
    if (m.status === "recording" || m.status === "processing") return "busy";
    return this.transaction(() => {
      const at = this.iso();
      this.run(
        "INSERT INTO notes (meeting_id, markdown, model, generated_at, edited_at) VALUES (?, ?, 'manual', ?, ?) ON CONFLICT (meeting_id) DO UPDATE SET markdown = excluded.markdown, edited_at = excluded.edited_at",
        id,
        markdown,
        at,
        at,
      );
      this.touch(id);
      return this.notes(id)!;
    });
  }

  // Folders (all private: there is nobody to share one with)

  listFolders(): FolderWithCount[] {
    return this.all<{ id: string; name: string; count: number }>(
      "SELECT f.id, f.name, (SELECT COUNT(*) FROM folder_meetings x WHERE x.folder_id = f.id) AS count FROM folders f ORDER BY f.name COLLATE NOCASE, f.id",
    ).map((f) => ({ id: f.id, name: f.name, space: "private", defaultTemplateId: null, meetingCount: f.count }));
  }

  createFolder(name: string): Folder {
    const id = randomUUID();
    this.run("INSERT INTO folders (id, name, created_at) VALUES (?, ?, ?)", id, name, this.iso());
    return { id, name, space: "private", defaultTemplateId: null };
  }

  renameFolder(id: string, name: string | undefined): Folder | null {
    if (name !== undefined) {
      this.transaction(() => {
        if (this.run("UPDATE folders SET name = ? WHERE id = ?", name, id) > 0) this.touchFiled(id);
      });
    }
    const f = this.one<{ id: string; name: string }>("SELECT id, name FROM folders WHERE id = ?", id);
    return f ? { ...f, space: "private", defaultTemplateId: null } : null;
  }

  /** Its meetings stay; only the folder goes. */
  deleteFolder(id: string): boolean {
    return this.transaction(() => {
      this.touchFiled(id);
      return this.run("DELETE FROM folders WHERE id = ?", id) > 0;
    });
  }

  /** Every meeting in the folder names it on its page: those pages changed. */
  private touchFiled(folderId: string): void {
    this.run("UPDATE meetings SET rev = rev + 1 WHERE id IN (SELECT meeting_id FROM folder_meetings WHERE folder_id = ?)", folderId);
  }

  /** False when the folder or the meeting doesn't exist. */
  fileMeeting(folderId: string, meetingId: string): boolean {
    if (!this.one("SELECT 1 FROM folders WHERE id = ?", folderId) || !this.record(meetingId)) return false;
    this.transaction(() => {
      if (this.run("INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) VALUES (?, ?, ?)", folderId, meetingId, this.iso()) > 0) this.touch(meetingId);
    });
    return true;
  }

  unfileMeeting(folderId: string, meetingId: string): void {
    this.transaction(() => {
      if (this.run("DELETE FROM folder_meetings WHERE folder_id = ? AND meeting_id = ?", folderId, meetingId) > 0) this.touch(meetingId);
    });
  }

  // What the window keeps a copy of

  settings(): Settings {
    return { defaultTemplateId: LOCAL_TEMPLATE.id };
  }

  templates(): Template[] {
    return [LOCAL_TEMPLATE];
  }

  /** GET /sync: every row with its folders, and a version that moves when its page does. */
  snapshot(): SyncSnapshot {
    const filed = new Map<string, string[]>();
    for (const { meeting_id, folder_id } of this.all<{ meeting_id: string; folder_id: string }>("SELECT meeting_id, folder_id FROM folder_meetings ORDER BY added_at")) {
      const list = filed.get(meeting_id);
      if (list) list.push(folder_id);
      else filed.set(meeting_id, [folder_id]);
    }
    const meetings: SyncMeetingRow[] = this.all<MeetingRecord>("SELECT * FROM meetings ORDER BY starts_at DESC, id DESC").map((m) => ({
      ...this.toRow(m),
      folderIds: filed.get(m.id) ?? [],
      version: String(m.rev),
    }));
    const body = { viewer: { id: THIS_MAC }, meetings, folders: this.listFolders(), templates: this.templates(), settings: this.settings() };
    return { version: digest(body), ...body };
  }

  // Search

  /**
   * One result per meeting, newest first: every word must start a word of one field (the title,
   * then the notes, the jottings, the transcript). SQLite narrows the meetings down; the match
   * and its excerpt are worked out here.
   */
  search(q: string, limit = 20): SearchResult[] {
    const words = searchWords(q).slice(0, 8);
    if (words.length === 0) return [];
    const like = (word: string) => `%${word.replace(/[\\%_]/g, "\\$&")}%`;
    const where: string[] = [];
    const params: string[] = [];
    for (const word of words) {
      where.push(
        `(m.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM notes n WHERE n.meeting_id = m.id AND n.markdown LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM jottings j WHERE j.meeting_id = m.id AND j.markdown LIKE ? ESCAPE '\\') OR EXISTS (SELECT 1 FROM segments s WHERE s.meeting_id = m.id AND s.text LIKE ? ESCAPE '\\'))`,
      );
      params.push(like(word), like(word), like(word), like(word));
    }
    const candidates = this.all<MeetingRecord>(`SELECT m.* FROM meetings m WHERE ${where.join(" AND ")} ORDER BY m.starts_at DESC, m.id DESC LIMIT 500`, ...params);
    const results: SearchResult[] = [];
    for (const m of candidates) {
      const transcript = () =>
        this.all<{ text: string }>("SELECT text FROM segments WHERE meeting_id = ? ORDER BY seq", m.id)
          .map((s) => s.text)
          .join(" ");
      const fields: [SearchField, () => string][] = [
        ["title", () => m.title],
        ["notes", () => this.notes(m.id)?.markdown ?? ""],
        ["jottings", () => this.jottings(m.id)?.markdown ?? ""],
        ["transcript", transcript],
      ];
      for (const [field, read] of fields) {
        const text = read();
        const hits = text ? wordHits(text, words) : null;
        if (!hits) continue;
        results.push({ meeting: this.toRow(m), field, snippet: snippet(text, words, hits) });
        break;
      }
      if (results.length >= limit) break;
    }
    return results;
  }
}
