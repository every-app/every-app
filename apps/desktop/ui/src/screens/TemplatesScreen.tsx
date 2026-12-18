import {
  DotsThreeIcon,
  LayoutIcon,
  LockIcon,
  PlusIcon,
  StarIcon,
  UsersIcon,
} from "@phosphor-icons/react";
import { useState } from "react";
import { Panel, PanelHead } from "../components/optic/Panel";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import type { Loadable, Space, Template } from "../types";
import { EmptyState, ErrorState, ScreenBody, ScreenTitle } from "./parts";

export interface TemplateDraft {
  name: string;
  instructions: string;
  visibility: Space;
}

export interface TemplatesScreenProps {
  templates: Loadable<Template[]>;
  /** The template open in the editor; "new" for an unsaved one. */
  selectedId: string | "new" | null;
  defaultTemplateId: string;
  orgName: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onSave: (id: string | null, draft: TemplateDraft) => void;
  onDelete?: (id: string) => void;
  onDuplicate?: (template: Template) => void;
  onMakeDefault?: (id: string) => void;
  onRetry?: () => void;
  saving?: boolean;
}

export function TemplatesScreen(props: TemplatesScreenProps) {
  const { templates } = props;
  const count =
    templates.status === "ready" ? templates.data.length : undefined;
  return (
    <ScreenBody
      head={
        <ScreenTitle
          actions={
            // Off while a new template is open: it would do nothing.
            <Button
              variant="outline"
              disabled={props.selectedId === "new"}
              onClick={props.onNew}
            >
              <PlusIcon aria-hidden />
              New template
            </Button>
          }
        >
          Templates
        </ScreenTitle>
      }
    >
      <div className="o-tpl-split">
        <Panel className="o-tpl-list" labelledBy="templates-list">
          {/* Not "Templates" again under the page's title: how many there are. */}
          <PanelHead
            id="templates-list"
            title={
              count === undefined
                ? "Templates"
                : count === 1
                  ? "1 template"
                  : `${count} templates`
            }
          />
          {templates.status === "loading" && (
            <div aria-busy aria-label="Loading" className="o-tpl-ghosts">
              {[70, 50, 60, 40].map((w) => (
                <span key={w} className="o-ghost" style={{ width: `${w}%` }} />
              ))}
            </div>
          )}
          {templates.status === "error" && (
            <p className="o-tpl-list-error">Couldn't load templates.</p>
          )}
          {templates.status === "ready" && (
            <TemplateList {...props} items={templates.data} />
          )}
        </Panel>
        <Panel className="o-tpl-editor">
          <EditorPane {...props} />
        </Panel>
      </div>
    </ScreenBody>
  );
}

function TemplateList({
  items,
  selectedId,
  defaultTemplateId,
  orgName,
  onSelect,
}: TemplatesScreenProps & { items: Template[] }) {
  const groups = [
    { label: "Built in", items: items.filter((t) => t.builtIn) },
    { label: "Mine", items: items.filter((t) => !t.builtIn && t.mine) },
    { label: orgName, items: items.filter((t) => !t.builtIn && !t.mine) },
  ].filter((g) => g.items.length > 0);
  return (
    <div className="o-tpl-groups">
      {groups.map((group) => (
        <div key={group.label} className="o-tpl-group">
          <h3 className="o-tpl-group-label">{group.label}</h3>
          <ul>
            {group.items.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-current={selectedId === t.id ? "true" : undefined}
                  onClick={() => onSelect(t.id)}
                  className="o-tpl-row"
                >
                  <span className="o-tpl-row-name">{t.name}</span>
                  {t.id === defaultTemplateId && (
                    <span className="o-tpl-default">Default</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function EditorPane(props: TemplatesScreenProps) {
  const { templates, selectedId } = props;
  if (templates.status === "error") {
    return <ErrorState message={templates.message} onRetry={props.onRetry} />;
  }
  if (templates.status === "loading") {
    return (
      <div aria-busy className="o-tpl-ghosts o-tpl-editor-ghosts">
        <span className="o-ghost" style={{ width: 192, height: 20 }} />
        <span className="o-ghost" style={{ width: "100%", height: 160 }} />
      </div>
    );
  }
  if (selectedId === "new")
    return <Editor key="new" {...props} template={null} />;
  const template = templates.data.find((t) => t.id === selectedId);
  if (!template) {
    return (
      <EmptyState icon={LayoutIcon} title="Pick a template">
        A template tells Every App how to write the notes: which sections, how
        much detail, what to pull out.
      </EmptyState>
    );
  }
  return <Editor key={template.id} {...props} template={template} />;
}

function Editor({
  template,
  defaultTemplateId,
  orgName,
  onSave,
  onDelete,
  onDuplicate,
  onMakeDefault,
  saving,
}: TemplatesScreenProps & { template: Template | null }) {
  const editable = !template || (template.mine && !template.builtIn);
  const initial: TemplateDraft = {
    name: template?.name ?? "",
    instructions: template?.instructions ?? "",
    visibility: template?.visibility ?? "private",
  };
  const [draft, setDraft] = useState(initial);
  const dirty =
    draft.name !== initial.name ||
    draft.instructions !== initial.instructions ||
    draft.visibility !== initial.visibility;
  const isDefault = template?.id === defaultTemplateId;

  return (
    <form
      className="o-tpl-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (editable && draft.name.trim()) onSave(template?.id ?? null, draft);
      }}
    >
      <div className="o-tpl-head">
        <input
          data-slot="title-input"
          aria-label="Template name"
          placeholder="Template name"
          readOnly={!editable}
          value={draft.name}
          maxLength={80}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          className="o-tpl-name-input"
        />
        {template && (
          <div className="o-tpl-actions">
            {isDefault ? (
              <span className="o-tpl-default">
                <StarIcon weight="fill" aria-hidden />
                Default
              </span>
            ) : (
              onMakeDefault && (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => onMakeDefault(template.id)}
                >
                  <StarIcon aria-hidden />
                  Make default
                </Button>
              )
            )}
            {(onDuplicate || (editable && onDelete)) && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      className="o-mac-more"
                      aria-label="More actions"
                    />
                  }
                >
                  <DotsThreeIcon weight="bold" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-40">
                  {onDuplicate && (
                    <DropdownMenuItem onClick={() => onDuplicate(template)}>
                      Duplicate
                    </DropdownMenuItem>
                  )}
                  {editable && onDelete && (
                    <>
                      {onDuplicate && <DropdownMenuSeparator />}
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => onDelete(template.id)}
                      >
                        Delete template…
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>

      {template?.builtIn && (
        <p className="o-tpl-note">
          Built in. Duplicate it to make your own version.
        </p>
      )}
      {template && !template.builtIn && !template.mine && (
        <p className="o-tpl-note">
          Shared by a teammate. Duplicate it to change it.
        </p>
      )}

      <label className="o-tpl-field">
        <span className="o-tpl-label">Instructions</span>
        <textarea
          data-slot="template-instructions"
          readOnly={!editable}
          value={draft.instructions}
          placeholder={
            '## Summary\nTwo or three sentences.\n\n## Action items\nBullets as "- [ ] owner: task".'
          }
          onChange={(event) =>
            setDraft({ ...draft, instructions: event.target.value })
          }
          rows={10}
          // Grows to fit the template, so a built-in reads whole without scrolling.
          className="o-input o-tpl-text"
        />
      </label>

      {editable && (
        <fieldset className="o-tpl-field">
          <legend className="o-tpl-label">Who can use it</legend>
          <div className="o-tpl-options">
            {(
              [
                {
                  value: "private",
                  icon: LockIcon,
                  title: "Only me",
                  hint: "In your template list only",
                },
                {
                  value: "team",
                  icon: UsersIcon,
                  title: orgName,
                  hint: "Everyone can write notes with it",
                },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={draft.visibility === option.value}
                onClick={() => setDraft({ ...draft, visibility: option.value })}
                className="o-tpl-option"
              >
                <option.icon aria-hidden />
                <span>
                  <span className="o-tpl-option-title">{option.title}</span>
                  <span className="o-tpl-option-hint">{option.hint}</span>
                </span>
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {editable && (
        <div className="o-tpl-foot">
          {template && dirty && (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => setDraft(initial)}
            >
              Discard
            </Button>
          )}
          <Button
            size="sm"
            type="submit"
            disabled={!dirty || !draft.name.trim()}
            pending={saving}
          >
            {template ? "Save" : "Create template"}
          </Button>
        </div>
      )}
    </form>
  );
}
