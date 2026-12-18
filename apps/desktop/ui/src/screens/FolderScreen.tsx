import { DotsThreeIcon } from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Panel, PanelHead } from "../components/optic/Panel";
import type { Folder, Loadable, MeetingRow, Template } from "../types";
import {
  ErrorState,
  MeetingList,
  QuietEmpty,
  ScreenBody,
  ScreenTitle,
} from "./parts";

export interface FolderScreenProps {
  folder: Loadable<Folder>;
  meetings: Loadable<MeetingRow[]>;
  orgName: string;
  templates?: Template[];
  onOpenMeeting: (id: string) => void;
  onRename?: () => void;
  onDelete?: () => void;
  onSetDefaultTemplate?: (templateId: string | null) => void;
  onRetry?: () => void;
  now?: Date;
}

export function FolderScreen(props: FolderScreenProps) {
  const { folder } = props;
  if (folder.status === "error") {
    return (
      <ScreenBody head={<ScreenTitle>Folder</ScreenTitle>}>
        <ErrorState panel message={folder.message} onRetry={props.onRetry} />
      </ScreenBody>
    );
  }
  const data = folder.status === "ready" ? folder.data : null;
  const template = props.templates?.find(
    (t) => t.id === data?.defaultTemplateId,
  );
  return (
    <ScreenBody
      head={
        <ScreenTitle
          subtitle={
            data && (
              <>
                {data.space === "team"
                  ? `Everyone in ${props.orgName} sees this folder`
                  : "Only you see this folder"}
                {template && <> · Notes written with {template.name}</>}
              </>
            )
          }
          actions={data && <FolderMenu {...props} data={data} />}
        >
          {data ? (
            data.name
          ) : (
            <span className="o-ghost o-mac-title-ghost" aria-label="Loading" />
          )}
        </ScreenTitle>
      }
    >
      <MeetingsBody
        {...props}
        empty={
          <QuietEmpty>
            Nothing in this folder yet. To file a meeting here, open it and
            use Add to folder, under its title.
          </QuietEmpty>
        }
      />
    </ScreenBody>
  );
}

function FolderMenu(
  props: Omit<FolderScreenProps, "folder"> & { data: Folder },
) {
  const { data: folder, templates } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="o-mac-more"
            aria-label="Folder options"
          />
        }
      >
        <DotsThreeIcon weight="bold" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {props.onRename && (
          <DropdownMenuItem onClick={props.onRename}>Rename…</DropdownMenuItem>
        )}
        {templates && props.onSetDefaultTemplate && (
          <DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Write notes here with</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={folder.defaultTemplateId ?? ""}
              onValueChange={(id: string) =>
                props.onSetDefaultTemplate?.(id || null)
              }
            >
              <DropdownMenuRadioItem value="">
                My default template
              </DropdownMenuRadioItem>
              {templates.map((t) => (
                <DropdownMenuRadioItem key={t.id} value={t.id}>
                  {t.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
        )}
        {props.onDelete && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={props.onDelete}>
              Delete folder…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The folder's notes, on one panel with their count. */
function MeetingsBody({
  meetings,
  onOpenMeeting,
  onRetry,
  now,
  empty,
  showOwner,
}: {
  meetings: Loadable<MeetingRow[]>;
  onOpenMeeting: (id: string) => void;
  onRetry?: () => void;
  now?: Date;
  empty: React.ReactNode;
  showOwner?: boolean;
}) {
  const count =
    meetings.status === "ready" && meetings.data.length > 0
      ? meetings.data.length
      : undefined;
  return (
    <Panel labelledBy="folder-notes">
      <PanelHead id="folder-notes" title="Notes" count={count} />
      {meetings.status === "loading" ? (
        <MeetingList label="Notes" meetings={[]} onOpen={onOpenMeeting} loading={6} />
      ) : meetings.status === "error" ? (
        <ErrorState message={meetings.message} onRetry={onRetry} />
      ) : meetings.data.length === 0 ? (
        <div className="o-msg-divider">{empty}</div>
      ) : (
        <MeetingList
          label="Notes"
          meetings={meetings.data}
          onOpen={onOpenMeeting}
          now={now}
          showOwner={showOwner}
        />
      )}
    </Panel>
  );
}

export interface SharedScreenProps {
  meetings: Loadable<MeetingRow[]>;
  orgName: string;
  onOpenMeeting: (id: string) => void;
  onRetry?: () => void;
  now?: Date;
}

/** Team meetings other people own. */
export function SharedScreen(props: SharedScreenProps) {
  return (
    <ScreenBody
      head={
        <ScreenTitle
          subtitle={`Notes your teammates in ${props.orgName} shared`}
        >
          Shared with me
        </ScreenTitle>
      }
    >
      <MeetingsBody
        {...props}
        showOwner
        empty={
          <QuietEmpty>
            Nothing shared yet. When a teammate shares a meeting with the team
            or files it in a team folder, it shows up here.
          </QuietEmpty>
        }
      />
    </ScreenBody>
  );
}
