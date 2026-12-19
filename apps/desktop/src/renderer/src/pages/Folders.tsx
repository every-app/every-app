import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { FolderScreen, SharedScreen, type Loadable } from "@every-app/desktop-ui";
import type { Folder } from "@shared/contract";
import { useRun } from "../actions";
import { meOptions } from "../api";
import { ConfirmDialog, NameDialog } from "../dialogs";
import { accountFrom } from "../map";
import { useAppState } from "../bridge";
import { onThisMac } from "../gateway";
import { useEdits, useFolders, useMeetingsWhere, useSyncNow, useTemplates } from "../store/react";
import type { StoredMeeting } from "../store/tables";

function useOrgName(): string {
  const state = useAppState();
  const me = useQuery(meOptions);
  return accountFrom(me.data, state?.auth)?.orgName ?? "your team";
}

/** What the team shared: theirs, not yours. */
const sharedWithMe = (meeting: StoredMeeting) => meeting.visibility === "team" && !meeting.mine;

export function SharedPage() {
  const navigate = useNavigate();
  const meetings = useMeetingsWhere(sharedWithMe);
  return (
    <SharedScreen
      meetings={meetings}
      orgName={useOrgName()}
      onOpenMeeting={(id) => void navigate({ to: "/meetings/$id", params: { id } })}
      onRetry={useSyncNow()}
    />
  );
}

export function FolderPage({ id }: { id: string }) {
  const navigate = useNavigate();
  const run = useRun();
  const edit = useEdits();
  const orgName = useOrgName();
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const folders = useFolders();
  const meetings = useMeetingsWhere(useCallback((meeting: StoredMeeting) => meeting.folderIds.includes(id), [id]));
  const templates = useTemplates();
  // On this Mac nothing writes notes from a template: a folder has none to choose.
  const local = onThisMac(useAppState());

  const found = folders.status === "ready" ? folders.data.find((f) => f.id === id) : undefined;
  const folder: Loadable<Folder> =
    folders.status === "loading"
      ? { status: "loading" }
      : folders.status === "error"
        ? { status: "error", message: "Couldn't load your folders." }
        : found
          ? { status: "ready", data: found }
          : { status: "error", message: "This folder was deleted, or you no longer have access to it." };

  return (
    <>
      <FolderScreen
        key={id}
        folder={folder}
        meetings={meetings}
        orgName={orgName}
        templates={
          templates.status === "ready" && !local
            ? templates.data.templates.filter((t) => found?.space !== "team" || t.builtIn || t.visibility === "team")
            : undefined
        }
        onOpenMeeting={(meetingId) => void navigate({ to: "/meetings/$id", params: { id: meetingId } })}
        onRename={() => setDialog("rename")}
        onDelete={() => setDialog("delete")}
        onSetDefaultTemplate={(defaultTemplateId) =>
          void run(() => edit.updateFolder(id, { defaultTemplateId }), "Couldn't change the folder's template.")
        }
        onRetry={useSyncNow()}
      />
      <NameDialog
        open={dialog === "rename"}
        onOpenChange={(open) => !open && setDialog(null)}
        title="Rename folder"
        submitLabel="Rename"
        initialName={found?.name}
        onSubmit={async (name) => {
          setDialog(null);
          await run(() => edit.updateFolder(id, { name }), "Couldn't rename the folder.");
        }}
      />
      <ConfirmDialog
        open={dialog === "delete"}
        onOpenChange={(open) => !open && setDialog(null)}
        title={`Delete “${found?.name ?? "folder"}”?`}
        description="The meetings in it stay; they're only taken out of this folder."
        confirmLabel="Delete folder"
        onConfirm={() => {
          setDialog(null);
          // Away from the folder's page first: it is gone from the sidebar at once.
          void navigate({ to: "/" }).then(() => run(() => edit.deleteFolder(id), "Couldn't delete the folder."));
        }}
      />
    </>
  );
}
