import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Btn, Switch, ConfirmAction } from "@/client/components/optic";
import { Row, Section } from "@/client/components/optic/workspace";
import { SegmentedToggle } from "@/client/components/SegmentedToggle";
import { change, useDemo } from "../store";
import { go } from "../nav";
import { domain, owner } from "../data/model";
import { FormDialog, Field, field } from "../ui/shared";
import { appConnected, connectApp, setConnection } from "./workspace";

export function SettingSwitch({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <Row label={label} description={description}>
      <Switch
        aria-label={label}
        disabled={disabled}
        checked={checked}
        onCheckedChange={onChange}
      />
    </Row>
  );
}

export function ThemeRow() {
  const s = useDemo();
  return (
    <Row label="Theme" description="For this browser.">
      <SegmentedToggle
        label="Theme"
        showLabels
        value={s.theme}
        items={[
          { value: "system", label: "System" },
          { value: "light", label: "Light" },
          { value: "dark", label: "Dark" },
        ]}
        onChange={(theme) =>
          change((d) => {
            d.theme = theme;
          })
        }
      />
    </Row>
  );
}

export function SiteDetails({
  children,
  project = false,
}: {
  children?: ReactNode;
  project?: boolean;
}) {
  const s = useDemo();
  const [editing, setEditing] = useState(false);
  return (
    <Section title="General">
      <Row label={project ? "Name" : "Site name"} description={s.siteName}>
        <Btn onClick={() => setEditing(true)}>Rename</Btn>
      </Row>
      <Row label={project ? "Primary domain" : "Domain"} description={domain}>
        <span className="demo-tag">Demo site</span>
      </Row>
      {children}
      {editing && (
        <FormDialog
          title={project ? "Rename project" : "Rename site"}
          description="This name appears in OpenAnalytics and OpenSEO."
          onClose={() => setEditing(false)}
          onSave={(form) => {
            const name = field(form, "name");
            if (!name) return;
            change((d) => {
              d.siteName = name;
            });
            setEditing(false);
            toast.success("Site renamed");
          }}
        >
          <Field label="Site name">
            <input
              name="name"
              className="o-input"
              autoFocus
              required
              pattern=".*\S.*"
              defaultValue={s.siteName}
              maxLength={55}
            />
          </Field>
        </FormDialog>
      )}
    </Section>
  );
}

export function GoogleLink({
  id,
  label,
}: {
  id: "search" | "mail" | "ga4";
  label: string;
}) {
  const w = useDemo().workspace;
  const [confirm, setConfirm] = useState(false);
  const account = w.accounts.find((a) => a.id === id);
  const linked = appConnected(w, id, id === "mail" ? "mail" : "seo");
  const available = w.providers.some((p) => p.id === "google" && p.ready);
  function update(next: boolean) {
    change((d) => {
      if (id === "ga4" && next)
        connectApp(d.workspace, "ga4", "google", "seo", label);
      else setConnection(d.workspace, id, next);
    });
    setConfirm(false);
    toast.success(label + (next ? " connected" : " disconnected"));
  }
  return (
    <Row
      label={
        linked ? owner.email : account ? "Disconnected" : "No account connected"
      }
      description={
        linked
          ? "Connected"
          : account
            ? "Saved data stays available."
            : undefined
      }
    >
      {linked ? (
        <Btn onClick={() => setConfirm(true)}>Disconnect</Btn>
      ) : available ? (
        <Btn onClick={() => update(true)}>
          {account ? "Reconnect" : "Connect"}
        </Btn>
      ) : (
        <Btn onClick={() => go("admin/providers")}>Set up Google</Btn>
      )}
      {confirm && (
        <ConfirmAction
          title={"Disconnect " + label + "?"}
          confirmLabel="Disconnect"
          onClose={() => setConfirm(false)}
          onConfirm={() => update(false)}
        >
          This changes your linked accounts in the demo. No real account is
          affected.
        </ConfirmAction>
      )}
    </Row>
  );
}

// Destructive actions have a local undo. Visiting another page in an archived
// project leads back to the same restore option, even on a saved deep link.
export function ArchiveRow({
  label,
  description,
  confirmLabel,
  onConfirm,
}: {
  label: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <Row label={label} description={description}>
      <Btn variant="danger" onClick={() => setConfirm(true)}>
        {confirmLabel}
      </Btn>
      {confirm && (
        <ConfirmAction
          title={label + "?"}
          confirmLabel={confirmLabel}
          onClose={() => setConfirm(false)}
          onConfirm={() => {
            setConfirm(false);
            onConfirm();
          }}
        >
          This hides the sample data in this app. You can restore it
          immediately.
        </ConfirmAction>
      )}
    </Row>
  );
}
