// Every change the window makes to Scribe's data. Most show at once and are put back if the server
// refuses (optimistic); the few whose result only the server knows (a new id, new notes) wait for
// its answer and then land in the copy. They take turns, each with its request and its answer in
// one turn (tables.ts). All of them throw what the server said when it refuses.
// Bridge-free and React-free, for the tests.

import type {
  CreateFolderInput,
  EditNotesResponse,
  FileMeetingResponse,
  FinishMeetingResponse,
  Folder,
  FolderResponse,
  Jottings,
  OkResponse,
  PatchMeetingInput,
  PatchMeetingResponse,
  SaveTemplateInput,
  SettingsResponse,
  ShareLinkResponse,
  Template,
  TemplateResponse,
  UpdateFolderInput,
  UpdateSettingsInput,
  UpdateTemplateInput,
  Visibility,
} from "@shared/contract";
import { newest, setDetail } from "./sync";
import { awaited, change, optimistic, put, write, type Store } from "./tables";

/** The writes the edits ask of Scribe: the app's `api` (api.ts), or a fake in the tests. */
export interface RemoteEdits {
  patchMeeting(id: string, body: PatchMeetingInput): Promise<PatchMeetingResponse>;
  deleteMeeting(id: string): Promise<OkResponse>;
  finishMeeting(id: string): Promise<FinishMeetingResponse>;
  editNotes(id: string, markdown: string): Promise<EditNotesResponse>;
  createShareLink(id: string): Promise<ShareLinkResponse>;
  revokeShareLink(id: string, linkId: string): Promise<OkResponse>;
  createFolder(body: CreateFolderInput): Promise<FolderResponse>;
  updateFolder(id: string, body: UpdateFolderInput): Promise<FolderResponse>;
  deleteFolder(id: string): Promise<OkResponse>;
  fileMeeting(folderId: string, meetingId: string): Promise<FileMeetingResponse>;
  unfileMeeting(folderId: string, meetingId: string): Promise<OkResponse>;
  createTemplate(body: SaveTemplateInput): Promise<TemplateResponse>;
  updateTemplate(id: string, body: UpdateTemplateInput): Promise<TemplateResponse>;
  deleteTemplate(id: string): Promise<OkResponse>;
  duplicateTemplate(id: string): Promise<TemplateResponse>;
  updateSettings(body: UpdateSettingsInput): Promise<SettingsResponse>;
}

export function edits(store: Store, remote: RemoteEdits, now: () => number = Date.now) {
  const { meetings, folders, templates, details, meta } = store;
  const iso = () => new Date(now()).toISOString();
  const nextPosition = (rows: { position: number }[]) => rows.reduce((max, row) => Math.max(max, row.position), -1) + 1;

  /** A title or who-sees-it change: on the row and on the page, then the page as the server has it. */
  async function patch(id: string, body: { title?: string; visibility?: Visibility }): Promise<void> {
    await optimistic(
      store,
      [meetings, details],
      () => {
        change(meetings, id, (row) => Object.assign(row, body));
        change(details, id, (detail) => Object.assign(detail.meeting, body));
      },
      () => remote.patchMeeting(id, body),
      ({ meeting }) => setDetail(store, meeting, undefined, now()),
    );
  }

  return {
    retitle: (id: string, title: string) => patch(id, { title }),
    setVisibility: (id: string, visibility: Visibility) => patch(id, { visibility }),

    /** Choose the template (null: back to the default). True when the notes are being rewritten. */
    async setTemplate(id: string, templateId: string | null): Promise<boolean> {
      const { rewriting } = await awaited(
        store,
        [meetings, details],
        () => remote.patchMeeting(id, { templateId }),
        ({ meeting }) => setDetail(store, meeting, undefined, now()),
      );
      return rewriting;
    },

    async editNotes(id: string, markdown: string): Promise<void> {
      await optimistic(
        store,
        [details],
        () =>
          change(details, id, (detail) => {
            const had = detail.meeting.notes;
            detail.meeting.notes = { markdown, model: had?.model ?? "manual", generatedAt: had?.generatedAt ?? iso(), editedAt: iso() };
          }),
        () => remote.editNotes(id, markdown),
        ({ notes }) => change(details, id, (detail) => void (detail.meeting.notes = notes)),
      );
    },

    /**
     * The notepad's own save answered: the copy holds what the server kept, unless a later save's
     * answer got here first. Not an edit to wait on.
     */
    async rememberJottings(id: string, jottings: Jottings): Promise<void> {
      if (store.disposed) return;
      // Known at once: a page stored or opened before the write below has had its turn has it too.
      store.notepads.set(id, newest(store.notepads.get(id), jottings) ?? jottings);
      await write(store, [details], () =>
        change(details, id, (detail) => {
          const had = detail.meeting.jottings;
          if (!had || jottings.updatedAt >= had.updatedAt) detail.meeting.jottings = jottings;
        }),
      );
    },

    async finish(id: string): Promise<void> {
      await awaited(
        store,
        [meetings, details],
        () => remote.finishMeeting(id),
        ({ meeting }) => {
          change(meetings, id, (row) => Object.assign(row, meeting));
          change(details, id, (detail) => Object.assign(detail.meeting, meeting));
        },
      );
    },

    /** `leave` runs once the server has deleted it and before it leaves the copy (its page goes first). */
    async remove(id: string, leave?: () => Promise<unknown>): Promise<void> {
      await awaited(
        store,
        [meetings, details],
        async () => {
          await remote.deleteMeeting(id);
          await leave?.();
        },
        () => {
          if (meetings.has(id)) meetings.delete(id);
          if (details.has(id)) details.delete(id);
        },
      );
    },

    /** Put it in a folder or take it out. True when filing it shared it with the team. */
    async setFiled(id: string, folderId: string, filed: boolean): Promise<boolean> {
      const team = folders.get(folderId)?.space === "team";
      const answer = await optimistic<FileMeetingResponse | OkResponse>(
        store,
        [meetings, details],
        () => {
          change(meetings, id, (row) => {
            row.folderIds = filed ? [...row.folderIds.filter((f) => f !== folderId), folderId] : row.folderIds.filter((f) => f !== folderId);
            // A meeting in a team folder is the team's to read.
            if (filed && team) row.visibility = "team";
          });
          if (filed && team) change(details, id, (detail) => void (detail.meeting.visibility = "team"));
        },
        () => (filed ? remote.fileMeeting(folderId, id) : remote.unfileMeeting(folderId, id)),
      );
      return "shared" in answer && answer.shared;
    },

    async createShareLink(id: string): Promise<ShareLinkResponse["link"]> {
      const { link } = await awaited(
        store,
        [details],
        () => remote.createShareLink(id),
        ({ link }) =>
          change(details, id, (detail) => {
            if (!detail.meeting.shareLinks.some((l) => l.id === link.id)) detail.meeting.shareLinks.push({ id: link.id, createdAt: iso() });
          }),
      );
      return link;
    },

    async revokeShareLink(id: string, linkId: string): Promise<void> {
      await optimistic(
        store,
        [details],
        () => change(details, id, (detail) => void (detail.meeting.shareLinks = detail.meeting.shareLinks.filter((l) => l.id !== linkId))),
        () => remote.revokeShareLink(id, linkId),
      );
    },

    async createFolder(input: CreateFolderInput): Promise<Folder> {
      const { folder } = await awaited(
        store,
        [folders],
        () => remote.createFolder(input),
        ({ folder: { id, name, space, defaultTemplateId } }) => put(folders, { id, name, space, defaultTemplateId, position: nextPosition(folders.toArray) }),
      );
      return folder;
    },

    async updateFolder(id: string, body: UpdateFolderInput): Promise<void> {
      await optimistic(
        store,
        [folders],
        () => change(folders, id, (folder) => Object.assign(folder, body)),
        () => remote.updateFolder(id, body),
      );
    },

    /** The meetings in it stay; they only leave the folder. */
    async deleteFolder(id: string): Promise<void> {
      await optimistic(
        store,
        [folders, meetings],
        () => {
          if (folders.has(id)) folders.delete(id);
          for (const row of meetings.toArray) {
            if (row.folderIds.includes(id)) change(meetings, row.id, (r) => void (r.folderIds = r.folderIds.filter((f) => f !== id)));
          }
        },
        () => remote.deleteFolder(id),
      );
    },

    /** Create (no id) or change a template: the server's answer lands in the copy. */
    async saveTemplate(id: string | null, draft: SaveTemplateInput): Promise<Template> {
      const { template } = await awaited(store, [templates], () => (id ? remote.updateTemplate(id, draft) : remote.createTemplate(draft)), keepTemplate);
      return template;
    },

    async duplicateTemplate(id: string): Promise<Template> {
      const { template } = await awaited(store, [templates], () => remote.duplicateTemplate(id), keepTemplate);
      return template;
    },

    async deleteTemplate(id: string): Promise<void> {
      await optimistic(
        store,
        [templates],
        () => {
          if (templates.has(id)) templates.delete(id);
        },
        () => remote.deleteTemplate(id),
      );
    },

    async setDefaultTemplate(defaultTemplateId: string): Promise<void> {
      await optimistic(
        store,
        [meta],
        () => put(meta, { key: "defaultTemplateId", value: defaultTemplateId }),
        () => remote.updateSettings({ defaultTemplateId }),
      );
    },
  };

  function keepTemplate({ template }: { template: Template }): void {
    put(templates, { ...template, position: templates.get(template.id)?.position ?? nextPosition(templates.toArray) });
  }
}

export type Edits = ReturnType<typeof edits>;
