import { useState } from "react";
import { ArrowsClockwiseIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import {
  SettingsSection,
  SettingsSummary,
  SettingsTab,
} from "@/client/components/SettingsLayout";
import {
  UsageByAppTable,
  UsageByMemberTable,
  UsageByModelTable,
  UsageByTargetTable,
} from "@/client/components/admin/UsageTables";
import { ToolCallsTable } from "@/client/components/admin/ToolCallsTable";
import { AuditTable } from "@/client/components/admin/AuditTable";
import { DataTableToolbar } from "@/client/components/table/DataTableToolbar";
import {
  SegmentedToggle,
  SegmentedToggleSize,
} from "@/client/components/SegmentedToggle";
import { Button } from "@/client/components/ui/button";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectValue,
  SelectItem,
} from "@/client/components/ui/select";
import {
  ACTIVITY_RANGE_ITEMS,
  DEFAULT_ACTIVITY_RANGE,
  windowStart,
  type ActivityRange,
} from "@/client/lib/activity";
import { formatCostCap, monthLabel } from "@/client/lib/usage";
import { useDemo } from "../store";
import { useRoute } from "../nav";
import { appInfo, standardApps, type AppId } from "../data/model";
import { FormDialog, Field, field } from "../ui/shared";
import { appSettings } from "./workspace";
import { edit } from "./controls";
import { auditRows, micros, months, toolCalls, usage } from "./reports";

function Filter({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
}) {
  const items = options.map(([value, label]) => ({ value, label }));
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger aria-label={label} className="max-w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function CapDialog({
  id,
  close,
}: {
  id: AppId | "default";
  close: () => void;
}) {
  const s = useDemo(),
    w = s.workspace;
  const value = id === "default" ? w.defaultCap : w.apps[id]?.cap;
  const [mode, setMode] = useState(
    value === undefined ? "default" : value === null ? "none" : "custom",
  );
  const name = id === "default" ? "Default monthly cap" : appInfo(s, id).name;
  return (
    <FormDialog
      title={id === "default" ? name : "Monthly cap for " + name}
      description={
        id === "default"
          ? "This applies to each app without its own cap. Only simulated costs appear here."
          : "The cap applies to provider costs in the current month. The demo will show when usage is paused."
      }
      onClose={close}
      onSave={(data) => {
        const limit =
          mode === "default"
            ? undefined
            : mode === "none"
              ? null
              : Number(field(data, "cost"));
        edit(
          "Changed monthly cap",
          name,
          (d) => {
            if (id === "default") d.defaultCap = limit ?? null;
            else appSettings(d, id).cap = limit;
          },
          "Monthly cap updated",
        );
        close();
      }}
    >
      <Field label="Monthly cap">
        <select
          className="o-input"
          value={mode}
          onChange={(e) => setMode(e.target.value)}
        >
          {id !== "default" && (
            <option value="default">
              Use default{" "}
              {w.defaultCap === null
                ? "(unlimited)"
                : "(" + formatCostCap(micros(w.defaultCap)!) + ")"}
            </option>
          )}
          <option value="none">No cap</option>
          <option value="custom">Custom cap</option>
        </select>
      </Field>
      {mode === "custom" && (
        <Field label="Dollars per month">
          <input
            className="o-input"
            name="cost"
            type="number"
            step="0.01"
            min="0.01"
            max="1000000"
            required
            defaultValue={value ?? w.defaultCap ?? 20}
          />
        </Field>
      )}
    </FormDialog>
  );
}
export function Usage() {
  const s = useDemo(),
    w = s.workspace;
  const [month, setMonth] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [dialog, setDialog] = useState<AppId | "default" | "model">();
  const close = () => setDialog(undefined);
  const data = usage(s, month),
    cap = micros(w.defaultCap);
  const ready = w.providers.find((p) => p.id === "openrouter")?.ready;
  return (
    <SettingsTab>
      <SettingsSection
        title={
          <>
            Usage{" "}
            <span className="o-count">
              {formatCostCap(
                data.byApp.reduce((cost, row) => cost + row.costMicros, 0),
              )}{" "}
              total
            </span>
          </>
        }
        hint="How much your apps use AI and other paid services, and what it costs."
        action={
          <>
            <Filter
              label="Month"
              value={String(month)}
              options={months(now).map((m, i) => [String(i), monthLabel(m)])}
              onChange={(v) => setMonth(Number(v))}
            />
            <Button
              variant="outline"
              size="icon"
              aria-label="Refresh usage"
              onClick={() => {
                setNow(Date.now());
                toast("Demo usage is up to date");
              }}
            >
              <ArrowsClockwiseIcon />
            </Button>
          </>
        }
      >
        <div className="grid divide-(--o-line) max-md:divide-y md:grid-cols-2 md:divide-x">
          <SettingsSummary
            label="AI default"
            value={
              <span className="wrap-anywhere">OpenRouter · {w.aiModel}</span>
            }
            detail={ready ? undefined : "Not configured"}
            action={
              <Button
                variant="outline"
                size="sm"
                aria-label="Change the AI default"
                onClick={() => setDialog("model")}
              >
                Change
              </Button>
            }
          />
          <SettingsSummary
            label="Default monthly cap"
            value={cap === null ? "Unlimited" : formatCostCap(cap)}
            action={
              <Button
                variant="outline"
                size="sm"
                aria-label={(cap ? "Edit" : "Set") + " the default monthly cap"}
                onClick={() => setDialog("default")}
              >
                {cap ? "Edit" : "Set default"}
              </Button>
            }
          />
        </div>
      </SettingsSection>
      <SettingsSection level={3} title="By app">
        <UsageByAppTable
          rows={data.byApp}
          isLoading={false}
          isCurrentMonth={month === 0}
          onSetCap={(row) => setDialog(row.appRowId as AppId)}
        />
      </SettingsSection>
      <SettingsSection level={3} title="By member">
        <UsageByMemberTable rows={data.byMember} isLoading={false} />
      </SettingsSection>
      <SettingsSection level={3} title="By provider">
        <UsageByTargetTable rows={data.byTarget} isLoading={false} />
      </SettingsSection>
      <SettingsSection level={3} title="By model">
        <UsageByModelTable rows={data.byModel} isLoading={false} />
      </SettingsSection>
      {dialog === "model" ? (
        <FormDialog
          title="AI default"
          description="Choose the default for apps that request a model. All AI responses are simulated."
          onClose={close}
          onSave={(data) => {
            const model = field(data, "model");
            edit(
              "Changed AI default",
              model,
              (d) => {
                d.aiModel = model;
              },
              "AI default updated",
            );
            close();
          }}
        >
          <Field label="Provider">
            <input className="o-input" value="OpenRouter" readOnly />
          </Field>
          <Field label="Model">
            <select className="o-input" name="model" defaultValue={w.aiModel}>
              {[
                "openai/gpt-4.1-mini",
                "anthropic/claude-sonnet-4",
                "google/gemini-2.5-flash",
              ].map((model) => (
                <option key={model}>{model}</option>
              ))}
            </select>
          </Field>
        </FormDialog>
      ) : dialog ? (
        <CapDialog id={dialog} close={close} />
      ) : null}
    </SettingsTab>
  );
}

const noMore = { hasMore: false, isLoading: false, load: async () => false };
export function Activity() {
  const s = useDemo(),
    w = s.workspace,
    route = useRoute();
  const view = route.query.get("view") === "audit" ? "audit" : "agent";
  const [range, setRange] = useState<ActivityRange>(DEFAULT_ACTIVITY_RANGE);
  const [app, setApp] = useState("");
  const [decision, setDecision] = useState("");
  const [risk, setRisk] = useState("");
  const [who, setWho] = useState("");
  const [type, setType] = useState("");
  const from = windowStart(range, Date.now()) ?? 0;
  const calls = toolCalls(s).filter(
    (c) =>
      c.createdAt >= from &&
      (!app || c.app.rowId === app) &&
      (!decision || decision === c.decision) &&
      (!risk || risk === c.tool.risk),
  );
  const events = auditRows(w).filter(
    (e) =>
      e.time >= from &&
      (!who || e.actor.name === who) &&
      (!type || e.type === type),
  );
  const ranges = (
    <SegmentedToggle
      label="Time range"
      size={SegmentedToggleSize.Filter}
      items={ACTIVITY_RANGE_ITEMS}
      value={range}
      onChange={setRange}
      showLabels
    />
  );
  const clear = () => {
    setApp("");
    setDecision("");
    setRisk("");
    setWho("");
    setType("");
    setRange(DEFAULT_ACTIVITY_RANGE);
  };
  const unique = (values: string[]) =>
    Array.from(new Set(values))
      .sort()
      .map<[string, string]>((v) => [v, v]);
  return (
    <SettingsTab>
      <SettingsSection
        title={view === "audit" ? "Audit log" : "Agent activity"}
        action={
          <SegmentedToggle
            label="View"
            size={SegmentedToggleSize.Toolbar}
            showLabels
            items={[
              { value: "agent", label: "Agent activity" },
              { value: "audit", label: "Audit" },
            ]}
            value={view}
            onChange={(v) =>
              route.setQuery({ view: v === "agent" ? undefined : v }, false)
            }
          />
        }
      >
        {view === "agent" ? (
          <ToolCallsTable
            calls={calls}
            isLoading={false}
            loadMore={noMore}
            isFiltered={!!(app || decision || risk || from)}
            onClearFilters={clear}
            toolbar={
              <DataTableToolbar>
                {ranges}
                <Filter
                  label="App"
                  options={[
                    ["", "All apps"],
                    ...standardApps.map<[string, string]>((id) => [
                      id,
                      appInfo(s, id).name,
                    ]),
                  ]}
                  value={app}
                  onChange={setApp}
                />
                <Filter
                  label="Decision"
                  options={[
                    ["", "All decisions"],
                    ["allowed", "Allowed"],
                    ["blocked", "Blocked"],
                  ]}
                  value={decision}
                  onChange={setDecision}
                />
                <Filter
                  label="Risk"
                  options={[
                    ["", "All risks"],
                    ["read", "Read"],
                    ["write", "Write"],
                  ]}
                  value={risk}
                  onChange={setRisk}
                />
              </DataTableToolbar>
            }
          />
        ) : (
          <AuditTable
            events={events}
            isLoading={false}
            loadMore={noMore}
            isFiltered={!!(who || type || from)}
            onClearFilters={clear}
            toolbar={
              <DataTableToolbar>
                {ranges}
                <Filter
                  label="Who"
                  options={[
                    ["", "Everyone"],
                    ...unique(w.audit.map((e) => e.actor)),
                  ]}
                  value={who}
                  onChange={setWho}
                />
                <Filter
                  label="Type"
                  options={[
                    ["", "All events"],
                    ...unique(w.audit.map((e) => e.action)),
                  ]}
                  value={type}
                  onChange={setType}
                />
              </DataTableToolbar>
            }
          />
        )}
      </SettingsSection>
    </SettingsTab>
  );
}
