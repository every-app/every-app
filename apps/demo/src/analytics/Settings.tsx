import { useState, useMemo } from "react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, GlassDialog } from "@/client/components/optic";
import { Row, Section } from "@/client/components/optic/workspace";
import { domain } from "../data/model";
import { go } from "../nav";
import { setPreferences, useDemo } from "../store";
import {
  ArchiveRow,
  SettingSwitch,
  SiteDetails,
} from "../settings/AppSettings";
import { Field, field, FormDialog } from "../ui/shared";
import { TopStats } from "./Overview";
import { reportData } from "./traffic";

function DashboardPreview({ close }: { close: () => void }) {
  const s = useDemo();
  const [metric, select] = useState("Visitors");
  const results = useMemo(() => reportData(s.created, 7, {}), [s.created]);
  return (
    <GlassDialog
      title={s.siteName}
      size="lg"
      description="Last 7 days · Private demo preview. No dashboard has been published."
      onClose={close}
      actions={<Btn onClick={close}>Done</Btn>}
    >
      <TopStats
        results={results}
        metric={metric}
        compare={false}
        onChange={select}
      />
    </GlassDialog>
  );
}

function Sharing() {
  const p = useDemo().preferences.analytics;
  const [dialog, setDialog] = useState<"path" | "preview">(),
    close = () => setDialog(undefined);
  return (
    <Section title="Sharing">
      <SettingSwitch
        label="Public dashboard"
        description="Preview what visitors would see. This demo never publishes a link."
        checked={p.sharing}
        onChange={(sharing) => setPreferences("analytics", { sharing })}
      />
      {p.sharing && (
        <>
          <Row label="Link path" description={"/share/" + p.linkPath}>
            <Btn onClick={() => setDialog("path")}>Edit path</Btn>
          </Row>
          <Row
            label="Public link"
            description="Only available in this browser."
          >
            <Btn onClick={() => setDialog("preview")}>Preview dashboard</Btn>
          </Row>
        </>
      )}
      {dialog === "path" && (
        <FormDialog
          title="Edit link path"
          description="Use lowercase letters, numbers and hyphens."
          onClose={close}
          onSave={(form) => {
            setPreferences("analytics", { linkPath: field(form, "path") });
            close();
          }}
        >
          <Field label="Link path">
            <input
              required
              className="o-input"
              name="path"
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              defaultValue={p.linkPath}
              maxLength={50}
            />
          </Field>
        </FormDialog>
      )}
      {dialog === "preview" && <DashboardPreview close={close} />}
    </Section>
  );
}

function Rules() {
  const p = useDemo().preferences.analytics;
  const [open, toggle] = useState(false),
    [adding, add] = useState(false);
  const [error, setError] = useState("");
  return (
    <Section
      title="Advanced"
      actions={
        <Btn size="sm" aria-expanded={open} onClick={() => toggle(!open)}>
          {open ? "Hide rules" : "Blocking rules"}
        </Btn>
      }
    >
      {open && (
        <>
          <Row
            label="Paths"
            description="Exclude visits to these paths. Use * to match a group of pages."
          >
            <Btn
              onClick={() => {
                setError("");
                add(true);
              }}
            >
              Add path
            </Btn>
          </Row>
          {p.blockedPaths.map((path) => (
            <Row key={path} label={path}>
              <Btn
                onClick={() =>
                  setPreferences("analytics", {
                    blockedPaths: p.blockedPaths.filter((x) => x !== path),
                  })
                }
              >
                Remove
              </Btn>
            </Row>
          ))}
          {adding && (
            <FormDialog
              title="Add path"
              save="Add path"
              onClose={() => add(false)}
              onSave={(form) => {
                const path = field(form, "path");
                if (
                  !path.startsWith("/") ||
                  path.startsWith("//") ||
                  p.blockedPaths.includes(path)
                )
                  return setError(
                    "Use a new path starting with a single slash.",
                  );
                setPreferences("analytics", {
                  blockedPaths: [...p.blockedPaths, path],
                });
                add(false);
              }}
            >
              <Field label="Path">
                <input
                  name="path"
                  required
                  className="o-input"
                  maxLength={75}
                  autoFocus
                  placeholder="/admin/*"
                />
              </Field>
              {error && (
                <p role="alert" className="demo-settings-error">
                  {error}
                </p>
              )}
            </FormDialog>
          )}
        </>
      )}
    </Section>
  );
}
export function SiteSettings() {
  const s = useDemo(),
    p = s.preferences.analytics;
  const [install, show] = useState(false);
  const set = (patch: Partial<typeof p>) => setPreferences("analytics", patch);
  if (p.archived)
    return (
      <Page title="Site settings">
        <Section title="Site removed">
          <Row
            label={s.siteName}
            description="The demo kept your data and saved reports in this browser."
          >
            <Btn
              onClick={() => {
                set({ archived: false });
                go("analytics/overview");
              }}
            >
              Restore site
            </Btn>
          </Row>
        </Section>
      </Page>
    );
  return (
    <Page title="Site settings" description={s.siteName}>
      <Section title="Install">
        <Row
          label="Tracking script"
          description={"Receiving sample traffic for " + domain}
        >
          <Btn onClick={() => show(true)}>View installation</Btn>
        </Row>
      </Section>
      <SiteDetails />
      <Sharing />
      <Section
        title="Tracking"
        description="These options apply to simulated visits only."
      >
        <SettingSwitch
          label="Track query parameters"
          checked={p.trackQueryParams}
          onChange={(trackQueryParams) => set({ trackQueryParams })}
        />
        <SettingSwitch
          label="Track URL hash"
          checked={p.trackHash}
          onChange={(trackHash) => set({ trackHash })}
        />
        <SettingSwitch
          label="Ignore Do Not Track"
          checked={p.ignoreDoNotTrack}
          onChange={(ignoreDoNotTrack) => set({ ignoreDoNotTrack })}
        />
        <SettingSwitch
          label="Auto-track outbound link clicks"
          checked={p.outbound}
          onChange={(outbound) => set({ outbound })}
        />
        <SettingSwitch
          label="Track file downloads"
          checked={p.downloads}
          onChange={(downloads) => set({ downloads })}
        />
        <SettingSwitch
          label="Track 404 pages"
          checked={p.notFound}
          onChange={(notFound) => set({ notFound })}
        />
      </Section>
      <Section title="Bot blocking">
        <SettingSwitch
          label="Block detected bots"
          checked={p.blockBots}
          onChange={(blockBots) => set({ blockBots })}
        />
        <SettingSwitch
          label="Block hosting and proxy traffic"
          checked={p.blockHosting}
          onChange={(blockHosting) => set({ blockHosting })}
        />
      </Section>
      <Rules />
      <Section title="Connections">
        <Row
          label="OpenSEO"
          description="Explore the keywords that bring people to the site."
        >
          <Btn onClick={() => go("seo/keywords")}>Open keyword research</Btn>
        </Row>
        <Row
          label="Google Search Console"
          description="Search performance uses fictional data."
        >
          <Btn onClick={() => go("seo/insights")}>View insights</Btn>
        </Row>
      </Section>
      <Section title="Danger zone">
        <ArchiveRow
          label="Delete site"
          description="Hide this site and its reports until you restore it."
          confirmLabel="Delete site"
          onConfirm={() => set({ archived: true })}
        />
      </Section>
      {install && (
        <GlassDialog
          title="Install"
          description="A website normally records a visit when its tracking script runs. Try a sample page here. This demo installs nothing."
          onClose={() => show(false)}
          actions={<Btn onClick={() => show(false)}>Done</Btn>}
        >
          <div className="o-area-workspace">
            <Row label="Site" description={domain}>
              Demo
            </Row>
            <Row
              label="Sample visit"
              description="/backlink-checker?source=roundup#results"
            >
              <Btn
                onClick={() => {
                  const blocked = p.blockedPaths.some((path) =>
                    path.endsWith("*")
                      ? "/backlink-checker".startsWith(path.slice(0, -1))
                      : path === "/backlink-checker",
                  );
                  toast(
                    blocked
                      ? "Sample visit blocked by a path rule"
                      : "Sample page view · /backlink-checker" +
                          (p.trackQueryParams ? "?source=roundup" : "") +
                          (p.trackHash ? "#results" : ""),
                  );
                }}
              >
                Test tracking
              </Btn>
            </Row>
          </div>
        </GlassDialog>
      )}
    </Page>
  );
}
