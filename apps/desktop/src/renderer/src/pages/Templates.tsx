import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { TemplatesScreen, type Loadable } from "@every-app/desktop-ui";
import type { Template } from "@shared/contract";
import { useRun } from "../actions";
import { meOptions } from "../api";
import { ConfirmDialog } from "../dialogs";
import { accountFrom } from "../map";
import { useAppState } from "../bridge";
import { useEdits, useSyncNow, useTemplates } from "../store/react";

export function TemplatesPage({ selected }: { selected?: string }) {
  const state = useAppState();
  const navigate = useNavigate();
  const run = useRun();
  const edit = useEdits();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const templates = useTemplates();
  const me = useQuery(meOptions);
  const select = (id: string | undefined) => void navigate({ to: "/templates", search: id ? { id } : {} });
  const list = useMemo<Loadable<Template[]>>(
    () => (templates.status === "ready" ? { status: "ready", data: templates.data.templates } : templates),
    [templates],
  );
  const toDelete = list.status === "ready" ? list.data.find((t) => t.id === deleting) : undefined;

  return (
    <>
      <TemplatesScreen
        templates={list}
        selectedId={selected ?? null}
        defaultTemplateId={templates.status === "ready" ? templates.data.defaultTemplateId : "general"}
        orgName={accountFrom(me.data, state?.auth)?.orgName ?? "Team"}
        saving={saving}
        onSelect={select}
        onNew={() => select("new")}
        onSave={(id, draft) => {
          setSaving(true);
          void run(async () => {
            const template = await edit.saveTemplate(id, draft);
            select(template.id);
          }, "Couldn't save the template.").finally(() => setSaving(false));
        }}
        onDuplicate={(template) =>
          void run(async () => {
            const copy = await edit.duplicateTemplate(template.id);
            select(copy.id);
          }, "Couldn't duplicate the template.")
        }
        onDelete={setDeleting}
        onMakeDefault={(defaultTemplateId) => void run(() => edit.setDefaultTemplate(defaultTemplateId), "Couldn't change your default template.")}
        onRetry={useSyncNow()}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete “${toDelete?.name ?? "template"}”?`}
        description="Notes already written with it stay as they are."
        confirmLabel="Delete template"
        onConfirm={() => {
          const id = deleting;
          setDeleting(null);
          if (!id) return;
          // It leaves the list at once, so nothing is selected anymore.
          select(undefined);
          void run(() => edit.deleteTemplate(id), "Couldn't delete the template.");
        }}
      />
    </>
  );
}
