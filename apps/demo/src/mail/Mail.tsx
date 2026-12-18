import { track } from "../usage";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArchiveIcon,
  ArrowBendUpLeftIcon,
  ArrowBendUpRightIcon,
  ArrowLeftIcon,
  ArrowUUpLeftIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  EnvelopeIcon,
  EnvelopeOpenIcon,
  FolderIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  PencilSimpleIcon,
  SlidersHorizontalIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import {
  Btn,
  Checkbox,
  Panel,
  usePageShortcuts,
} from "@/client/components/optic";
import { MailboxSettings } from "./Settings";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/client/components/ui/dropdown-menu";
import { owner, shortDate, clock, when, type Thread } from "../data/model";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import {
  Avatar,
  Empty,
  Field,
  FormDialog,
  IconButton,
  Search,
  field,
} from "../ui/shared";
import { Compose, compose, reply } from "./compose";
import { inFolder, searchThreads } from "./actions";

const titles: Record<string, string> = {
  inbox: "Inbox",
  starred: "Starred",
  sent: "Sent",
  drafts: "Drafts",
  archive: "Archive",
  spam: "Spam",
  trash: "Trash",
};
function titleFor(route: Route) {
  if (route.query.get("q")) return "Search results";
  if (route.page === "label") return route.query.get("label") ?? "Label";
  return titles[route.page] ?? "Inbox";
}

function ToggleStar({ thread }: { thread: Thread }) {
  const action = thread.starred ? "Unstar" : "Star";
  return (
    <IconButton
      label={action + " " + thread.subject}
      size="sm"
      aria-pressed={thread.starred}
      className="mail-star"
      onClick={() =>
        change((d) => {
          d.threads.find((t) => t.id === thread.id)!.starred = !thread.starred;
        })
      }
    >
      <StarIcon weight={thread.starred ? "fill" : "bold"} />
    </IconButton>
  );
}

function Actions({
  rows,
  after,
}: {
  rows: Thread[];
  after: (leave: boolean) => void;
}) {
  const s = useDemo();
  const unread = rows.some((t) => t.unread);
  const archived = rows.every((t) => t.folder === "archive");
  const trashed = rows.every(
    (t) => t.folder === "trash" || t.folder === "spam",
  );
  function apply(patch: Partial<Thread>, result: string, leave = true) {
    function commit(undo: boolean) {
      change((d) => {
        for (const t of d.threads) {
          const row = rows.find((r) => r.id === t.id);
          if (!row) continue;
          for (const key of Object.keys(patch) as (keyof Thread)[])
            Object.assign(t, { [key]: undo ? row[key] : patch[key] });
        }
      });
    }
    commit(false);
    after(leave);
    toast(result, { action: { label: "Undo", onClick: () => commit(true) } });
  }
  return (
    <div className="demo-actions mail-tools">
      {archived || trashed ? (
        <IconButton
          label="Move to inbox"
          onClick={() => apply({ folder: "inbox" }, "Moved to inbox")}
        >
          <ArrowUUpLeftIcon />
        </IconButton>
      ) : (
        <IconButton
          label="Archive"
          onClick={() => apply({ folder: "archive" }, "Archived")}
        >
          <ArchiveIcon />
        </IconButton>
      )}
      {!trashed && (
        <IconButton
          label="Move to trash"
          onClick={() => apply({ folder: "trash" }, "Moved to Trash")}
        >
          <TrashIcon />
        </IconButton>
      )}
      <IconButton
        label={unread ? "Mark as read" : "Mark as unread"}
        onClick={() =>
          apply(
            { unread: !unread },
            unread ? "Marked as read" : "Marked as unread",
          )
        }
      >
        {unread ? <EnvelopeOpenIcon /> : <EnvelopeIcon />}
      </IconButton>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Label conversation"
          title="Label conversation"
          className="o-btn o-btn-quiet o-icon-btn"
        >
          <TagIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-48">
          {["", ...s.labels].map((label) => (
            <DropdownMenuItem
              key={label}
              onClick={() =>
                apply(
                  { label },
                  label ? "Label applied" : "Label removed",
                  false,
                )
              }
            >
              <span className="truncate">{label || "No label"}</span>
              {rows.every((r) => r.label === label) && (
                <CheckIcon className="ml-auto" />
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Move conversation"
          title="Move conversation"
          className="o-btn o-btn-quiet o-icon-btn"
        >
          <FolderIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {(["inbox", "archive", "spam", "trash"] as const)
            .filter((folder) => !rows.every((t) => t.folder === folder))
            .map((folder) => (
              <DropdownMenuItem
                key={folder}
                onClick={() => apply({ folder }, "Moved to " + titles[folder])}
              >
                {titles[folder]}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function MailList({
  route,
  rows,
  open,
}: {
  route: Route;
  rows: Thread[];
  open: (t: Thread) => void;
}) {
  const s = useDemo();
  const [selected, setSelected] = useState<string[]>([]);
  const checked = rows.filter((t) => selected.includes(t.id));
  const isDraft = route.page === "drafts" && !route.query.get("q");
  const count = isDraft ? s.drafts.length : rows.length;
  const title = titleFor(route);
  const all = checked.length === count;
  function select(id: string) {
    setSelected((old) =>
      old.includes(id) ? old.filter((key) => key !== id) : [...old, id],
    );
  }
  return (
    <Panel className="mail-list">
      <div className="mail-toolbar">
        {!isDraft && !!count && (
          <Checkbox
            label="Select all conversations"
            checked={all}
            indeterminate={!all && checked.length > 0}
            onChange={() => setSelected(all ? [] : rows.map((t) => t.id))}
          />
        )}
        {checked.length ? (
          <>
            <span className="demo-faint">{checked.length}</span>
            <Actions rows={checked} after={() => setSelected([])} />
          </>
        ) : (
          <>
            <h2 className="mail-folder-title">{title}</h2>
            {!isDraft && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="o-btn o-btn-quiet o-icon-btn"
                  aria-label="Filter mail"
                  title="Filter mail"
                >
                  <SlidersHorizontalIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {[
                    "is:unread",
                    "is:starred",
                    "in:sent",
                    "label:Outreach",
                    "from:mara",
                  ].map((q) => (
                    <DropdownMenuItem
                      key={q}
                      onClick={() => route.setQuery({ q })}
                    >
                      <MagnifyingGlassIcon />
                      {q}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <span className="demo-faint ml-auto demo-num">
              {count ? "1–" + count + " of " + count : "0 messages"}
            </span>
          </>
        )}
      </div>
      {!count && (
        <Empty
          title={
            route.query.get("q")
              ? "No matching messages"
              : "Nothing in " + title
          }
          body={
            route.query.get("q")
              ? "Try a name, subject or a filter like is:unread."
              : isDraft
                ? "Start a message and close it to save a draft."
                : "Messages you move here will show up in this folder."
          }
          action={
            route.query.get("q")
              ? "Clear search"
              : isDraft
                ? "Compose"
                : "Go to Inbox"
          }
          reset={() =>
            route.query.get("q")
              ? route.setQuery({ q: undefined })
              : isDraft
                ? route.setQuery({ compose: "new" })
                : go("mail/inbox")
          }
        />
      )}
      {isDraft
        ? [...s.drafts]
            .sort((a, b) => b.at - a.at)
            .map((draft) => (
              <div className="mail-row mail-draft-row" key={draft.id}>
                <button
                  className="mail-open"
                  onClick={() => route.setQuery({ compose: draft.id })}
                >
                  <span className="mail-person">
                    <span className="truncate">
                      {draft.to || "No recipient"}
                    </span>
                  </span>
                  <span className="mail-summary">
                    <b className="mail-draft-mark">Draft</b>
                    <span className="truncate">
                      {draft.subject || "(No subject)"}{" "}
                      <span className="demo-faint"> – {draft.body}</span>
                    </span>
                  </span>
                  <time>{when(draft.at)}</time>
                </button>
              </div>
            ))
        : rows.map((t) => {
            const last = t.messages.at(-1)!;
            const sent = route.page === "sent";
            const draft = s.drafts.find((d) => d.threadId === t.id);
            return (
              <div
                key={t.id}
                className="mail-row"
                data-unread={t.unread}
                data-checked={selected.includes(t.id)}
              >
                <span className="mail-check">
                  <Checkbox
                    label={"Select " + t.subject}
                    checked={selected.includes(t.id)}
                    onChange={() => select(t.id)}
                  />
                </span>
                <button
                  className="mail-avatar"
                  onClick={() => select(t.id)}
                  aria-label={"Select " + t.subject}
                  aria-pressed={selected.includes(t.id)}
                >
                  {selected.includes(t.id) ? (
                    <CheckIcon />
                  ) : (
                    <Avatar name={t.sender} />
                  )}
                </button>
                <ToggleStar thread={t} />
                <button
                  className="mail-open"
                  aria-label={"Open " + t.subject}
                  onClick={() => open(t)}
                >
                  <span className="mail-person">
                    <span className="truncate">
                      {sent ? "To: " : ""}
                      {t.sender}
                    </span>
                    {t.messages.length > 1 && (
                      <small>{t.messages.length}</small>
                    )}
                    {draft && <b className="mail-draft-mark">Draft</b>}
                  </span>
                  <span className="mail-summary">
                    {t.label && <span className="demo-tag">{t.label}</span>}
                    <span className="mail-subject">
                      {t.subject}{" "}
                      <span> – {last.body.replace(/\s+/g, " ")}</span>
                    </span>
                  </span>
                  <time>{when(last.at)}</time>
                </button>
              </div>
            );
          })}
    </Panel>
  );
}

function ThreadView({
  route,
  thread,
  rows,
  open,
  back,
}: {
  route: Route;
  thread: Thread;
  rows: Thread[];
  open: (t: Thread) => void;
  back: () => void;
}) {
  const s = useDemo();
  const index = rows.findIndex((t) => t.id === thread.id);
  const draft = s.drafts.find((d) => d.threadId === thread.id);
  const meeting = s.meetings.find(
    (m) => m.contactId === thread.contactId && thread.contactId,
  );
  const contact = s.contacts.find((c) => c.id === thread.contactId);
  const [collapsed, setCollapsed] = useState<number[]>(() =>
    thread.messages.slice(0, -1).map((_, i) => i),
  );
  useEffect(() => {
    if (thread.unread)
      change((d) => {
        d.threads.find((t) => t.id === thread.id)!.unread = false;
      });
  }, [thread.id]);
  usePageShortcuts({
    r: () => reply(route, thread),
    j: () => {
      if (rows[index + 1]) open(rows[index + 1]);
    },
    k: () => {
      if (rows[index - 1]) open(rows[index - 1]);
    },
  });
  return (
    <Panel className="mail-thread">
      <div className="mail-toolbar">
        <IconButton label={"Back to " + titleFor(route)} onClick={back}>
          <ArrowLeftIcon />
        </IconButton>
        <Actions
          rows={[thread]}
          after={(leave) => {
            if (leave) back();
          }}
        />
        {index >= 0 && (
          <div className="mail-next">
            <span className="demo-faint">
              {index + 1} of {rows.length}
            </span>
            <IconButton
              label="Previous conversation"
              disabled={!index}
              onClick={() => open(rows[index - 1])}
            >
              <CaretLeftIcon />
            </IconButton>
            <IconButton
              label="Next conversation"
              disabled={index === rows.length - 1}
              onClick={() => open(rows[index + 1])}
            >
              <CaretRightIcon />
            </IconButton>
          </div>
        )}
      </div>
      <div className="mail-thread-head">
        <div className="demo-actions">
          <h1>{thread.subject}</h1>
          {thread.label && <span className="demo-tag">{thread.label}</span>}
          <ToggleStar thread={thread} />
        </div>
        {contact && (
          <div className="demo-actions mail-context">
            <button
              className="demo-link"
              onClick={() => go("crm/contacts/" + contact.id)}
            >
              {contact.company} in OpenCRM
            </button>
            {meeting && (
              <>
                <span aria-hidden>·</span>
                <button
                  className="demo-link"
                  onClick={() => go("scribe/meeting/" + meeting.id)}
                >
                  Meeting notes
                </button>
              </>
            )}
            {s.custom?.pitches.some((pitch) =>
              s.deals.some(
                (d) => d.id === pitch.dealId && d.contactId === contact.id,
              ),
            ) && (
              <>
                <span aria-hidden>·</span>
                <button className="demo-link" onClick={() => go("outreach")}>
                  {s.custom.name}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {thread.messages.map((m, i) => {
        const closed = collapsed.includes(i);
        const name = m.fromMe ? (m.fromName ?? owner.name) : thread.sender;
        return (
          <article className="mail-message" key={i}>
            <button
              aria-expanded={!closed}
              className="mail-message-head"
              onClick={() =>
                setCollapsed((c) =>
                  closed ? c.filter((j) => j !== i) : [...c, i],
                )
              }
            >
              <Avatar name={name} />
              <span className="mail-sender">
                <b>{name}</b>
                <span className="mail-address">
                  {" "}
                  &lt;{m.fromMe ? owner.email : thread.address}&gt;
                </span>
                <small>
                  {closed
                    ? m.body.replace(/\s+/g, " ")
                    : "to " + (m.fromMe ? thread.address : "me")}
                </small>
              </span>
              <time>
                {shortDate(m.at)} · {clock(m.at)}
              </time>
            </button>
            {!closed && <p>{m.body}</p>}
            {!closed && m.signature && <p>{m.signature}</p>}
          </article>
        );
      })}
      <div className="mail-reply demo-actions">
        <Btn
          variant="primary"
          icon={<ArrowBendUpLeftIcon />}
          onClick={() => reply(route, thread)}
        >
          {draft ? "Continue draft" : "Reply"}
        </Btn>
        {!draft && (
          <Btn
            icon={<PencilSimpleIcon />}
            onClick={() => reply(route, thread, true)}
          >
            Draft with AI
          </Btn>
        )}
        <Btn
          icon={<ArrowBendUpRightIcon />}
          onClick={() =>
            compose({
              subject: "Fwd: " + thread.subject,
              body: "\n\nForwarded message\n" + thread.messages.at(-1)!.body,
            })
          }
        >
          Forward
        </Btn>
      </div>
    </Panel>
  );
}

export function Mail({ route }: { route: Route }) {
  const s = useDemo();
  const { page, id, query, setQuery } = route;
  const q = query.get("q") ?? "";
  const label = query.get("label");
  const composeId = query.get("compose");
  const thread = s.threads.find((t) => t.id === id);
  const [error, setError] = useState("");
  const rows = (
    q
      ? searchThreads(s.threads, q)
      : s.threads.filter((t) => inFolder(t, page, label))
  ).sort((a, b) => b.messages.at(-1)!.at - a.messages.at(-1)!.at);
  function to(id?: string) {
    const qs = new URLSearchParams(query);
    qs.delete("compose");
    go("mail/" + page + (id ? "/" + id : "") + (qs.size ? "?" + qs : ""));
  }
  const open = (t: Thread) => {
    track("demo_action", { action: "open_email" });
    to(t.id);
  };
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [page, thread?.id]);
  function onSearch(next: string) {
    if (thread || page === "settings")
      go("mail/inbox?q=" + encodeURIComponent(next));
    else setQuery({ q: next });
  }
  usePageShortcuts({
    c: () => {
      if (!s.preferences.mail.archived) setQuery({ compose: "new" });
    },
  });
  let view: ReactNode;
  if (page === "settings" || s.preferences.mail.archived)
    view = <MailboxSettings />;
  else
    view = (
      <div className="o-page">
        <div className="o-scroll mail-scroll" ref={scroll}>
          <div className="mail-top">
            {!thread && <h1>{titleFor(route)}</h1>}
            <Search
              label="Search mail"
              keys
              value={q}
              onChange={onSearch}
              placeholder="Search mail"
              wide
            />
            <span className="mail-identity">{owner.email}</span>
            <Btn
              variant={thread ? "secondary" : "primary"}
              className="mail-mobile-compose"
              aria-label="Compose"
              icon={<NotePencilIcon />}
              onClick={() => setQuery({ compose: "new" })}
            />
          </div>
          {thread ? (
            <ThreadView
              key={thread.id}
              route={route}
              thread={thread}
              rows={rows}
              open={open}
              back={() => to()}
            />
          ) : (
            <MailList
              key={page + label + q}
              route={route}
              rows={rows}
              open={open}
            />
          )}
        </div>
      </div>
    );
  const close = () => {
    setQuery({ new: undefined });
    setError("");
  };
  return (
    <>
      {view}
      {!s.preferences.mail.archived && composeId && (
        <Compose route={route} id={composeId} />
      )}
      {query.get("new") === "label" && (
        <FormDialog
          title="New label"
          onClose={close}
          save="Create label"
          onSave={(data) => {
            const label = field(data, "name");
            if (
              !label ||
              s.labels.some((l) => l.toLowerCase() === label.toLowerCase())
            ) {
              setError("Use a unique label name.");
              return;
            }
            change((d) => {
              d.labels.push(label);
            });
            close();
            toast("Label created");
          }}
        >
          <Field label="Name">
            <input
              className="o-input"
              name="name"
              maxLength={32}
              autoFocus
              required
            />
          </Field>
          {error && (
            <p role="alert" className="demo-bad">
              {error}
            </p>
          )}
        </FormDialog>
      )}
    </>
  );
}
