import { useState } from "react";
import {
  ArrowClockwiseIcon,
  CheckIcon,
  FileTextIcon,
  PlusIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, ConfirmAction, Panel, Seg } from "@/client/components/optic";
import { Section } from "@/client/components/optic/workspace";
import { toggle, uid, when, type Brief } from "../data/model";
import { initialQuery, sitePages, uniqueQuery } from "../data/search";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import {
  Empty,
  Field,
  FormDialog,
  IconButton,
  Item,
  Stats,
} from "../ui/shared";
import { SEOSettings } from "./Settings";
import { Dashboard, DomainOverview, health, Insights } from "./Dashboard";
import {
  KeywordList,
  Opportunities,
  Research,
  WordDetail,
  briefLink,
} from "./Keywords";
import { plan, siteIssues } from "./search";

function Audit() {
  const s = useDemo();
  const [view, setView] = useState("open");
  const [checking, setChecking] = useState(false);
  const { score, open } = health(s.auditDone);
  const resolved = view === "done";
  const issues = resolved
    ? siteIssues.filter((i) => s.auditDone.includes(i.title))
    : open;
  return (
    <Page
      title="Site Audit"
      description="Review a simulated scan of your website."
      actions={
        <Btn
          icon={<ArrowClockwiseIcon />}
          disabled={checking}
          onClick={() => {
            setChecking(true);
            window.setTimeout(() => {
              setChecking(false);
              setView("open");
              toast.success(
                "Demo scan complete · " + sitePages.length + " pages checked",
              );
            }, 850);
          }}
        >
          {checking ? "Scanning…" : "Run audit"}
        </Btn>
      }
    >
      <Stats
        items={[
          { label: "Health score", value: score + "%" },
          { label: "Pages checked", value: sitePages.length },
          {
            label: "Errors",
            value: open.filter((i) => i.severity === "Error").length,
          },
          { label: "Issues", value: open.length },
        ]}
      />
      <Section
        title="Issues"
        count={issues.length}
        actions={
          <Seg
            label="Audit status"
            options={[
              { value: "open", label: "Open" },
              { value: "done", label: "Resolved" },
            ]}
            value={view}
            onChange={setView}
          />
        }
      >
        {issues.map((i) => (
          <div className="demo-issue" key={i.title}>
            <div className="demo-tools">
              <div className="demo-actions">
                <span
                  className="demo-tag"
                  data-tone={
                    i.severity === "Error"
                      ? "red"
                      : i.severity === "Warning"
                        ? "orange"
                        : "blue"
                  }
                >
                  {i.severity}
                </span>
                <b>{i.title}</b>
              </div>
              <Btn
                size="sm"
                icon={resolved ? undefined : <CheckIcon />}
                onClick={() => change((d) => toggle(d.auditDone, i.title))}
              >
                {resolved ? "Reopen" : "Mark resolved"}
              </Btn>
            </div>
            <p className="demo-soft">{i.text}</p>
            <button
              className="demo-link"
              onClick={() =>
                go("seo/insights?page=" + encodeURIComponent(i.page))
              }
            >
              {i.page}
            </button>
          </div>
        ))}
        {!issues.length && (
          <Empty
            title={resolved ? "No resolved issues" : "All issues resolved"}
          />
        )}
      </Section>
    </Page>
  );
}
function BriefDialog({
  term,
  brief,
  close,
}: {
  term: string;
  brief?: Brief;
  close: () => void;
}) {
  const s = useDemo();
  const word = s.keywords.find((k) => k.term === term);
  const [keyword, setKeyword] = useState(term);
  const [body, setBody] = useState(brief?.body ?? plan(term, word?.page));
  const [title, setTitle] = useState(
    brief?.title ?? term[0].toUpperCase() + term.slice(1) + " for Finch & Fern",
  );
  return (
    <FormDialog
      title={brief ? "Edit content brief" : "Create content brief"}
      description="Edit this simulated AI draft before saving it to your plan."
      save="Save brief"
      wide
      onClose={close}
      disabled={!title.trim() || !body.trim() || !keyword.trim()}
      onSave={() => {
        const record = {
          id: brief?.id ?? uid(),
          term: uniqueQuery(keyword),
          title: title.trim(),
          body: body.trim(),
          updated: Date.now(),
        };
        change((d) => {
          d.briefs = [record, ...d.briefs.filter((b) => b.id !== record.id)];
        });
        close();
        toast.success("Content brief saved");
      }}
    >
      <Field label="Target keyword">
        <input
          className="o-input"
          maxLength={100}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
        />
      </Field>
      <Field label="Title">
        <input
          className="o-input"
          required
          maxLength={150}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label="Outline">
        <textarea
          className="o-input"
          rows={11}
          maxLength={4000}
          required
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </Field>
      <div>
        <Btn
          size="sm"
          disabled={!keyword.trim()}
          onClick={() => {
            const key = uniqueQuery(keyword);
            setBody(plan(key, s.keywords.find((k) => k.term === key)?.page));
            setTitle(key[0].toUpperCase() + key.slice(1) + " for Finch & Fern");
          }}
        >
          Regenerate for keyword
        </Btn>
      </div>
    </FormDialog>
  );
}
function Briefs({ route }: { route: Route }) {
  const s = useDemo();
  const [remove, setRemove] = useState<Brief>();
  const brief = s.briefs.find((b) => b.id === route.id);
  const term = brief?.term || uniqueQuery(route.query.get("new") ?? "");
  return (
    <Page
      title="Content briefs"
      actions={
        <Btn
          variant="primary"
          icon={<PlusIcon />}
          onClick={() => go(briefLink(initialQuery))}
        >
          New brief
        </Btn>
      }
    >
      <Panel className="demo-clip">
        {s.briefs.map((b) => (
          <div className="demo-report" key={b.id}>
            <Item
              lead={<FileTextIcon />}
              title={b.title}
              description={b.term}
              meta={when(b.updated)}
              onClick={() => go("seo/briefs/" + b.id)}
            />
            <IconButton
              label={"Delete " + b.title}
              onClick={() => setRemove(b)}
            >
              <TrashIcon />
            </IconButton>
          </div>
        ))}
        {!s.briefs.length && (
          <Empty
            title="Plan a page"
            body="Turn a keyword opportunity into a content brief."
            reset={() => go("seo/opportunities")}
            action="Find opportunities"
          />
        )}
      </Panel>
      {term && (
        <BriefDialog
          key={term}
          term={term}
          brief={brief}
          close={() => go("seo/briefs", true)}
        />
      )}
      {remove && (
        <ConfirmAction
          title="Delete content brief?"
          confirmLabel="Delete brief"
          onClose={() => setRemove(undefined)}
          onConfirm={() => {
            change((d) => {
              d.briefs = d.briefs.filter((b) => b.id !== remove.id);
            });
            setRemove(undefined);
          }}
        >
          {remove.title} will be removed from this plan.
        </ConfirmAction>
      )}
    </Page>
  );
}
function PageForRoute({ route }: { route: Route }) {
  switch (route.page) {
    case "keywords":
      return <Research key={route.query.get("q")} route={route} />;
    case "rank-tracking":
    case "saved":
      return <KeywordList key={route.page} route={route} />;
    case "insights":
      return <Insights route={route} />;
    case "domain":
      return <DomainOverview key={route.query.get("domain")} route={route} />;
    case "opportunities":
      return <Opportunities route={route} />;
    case "audit":
      return <Audit />;
    case "briefs":
      return <Briefs route={route} />;
    case "settings":
      return <SEOSettings route={route} />;
    default:
      return <Dashboard route={route} />;
  }
}
export function SEO({ route }: { route: Route }) {
  const s = useDemo();
  if (s.preferences.seo.archived) return <SEOSettings route={route} />;
  const word = s.keywords.find((k) => k.term === route.query.get("kw"));
  return (
    <>
      <PageForRoute route={route} />
      {word && route.page !== "keywords" && (
        <WordDetail word={word} route={route} />
      )}
    </>
  );
}
