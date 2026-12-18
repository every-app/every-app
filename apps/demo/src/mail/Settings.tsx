import { useState } from "react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { PageHead, PageFrame } from "@/client/components/optic/PageFrame";
import { Btn } from "@/client/components/optic";
import { Row, Section } from "@/client/components/optic/workspace";
import {
  ArchiveRow,
  GoogleLink,
  SettingSwitch,
  ThemeRow,
} from "../settings/AppSettings";
import { owner } from "../data/model";
import { go } from "../nav";
import { change, setPreferences, useDemo } from "../store";
import { incomingSample, mailboxReady } from "./actions";

export function MailboxSettings() {
  const s = useDemo(),
    saved = s.preferences.mail;
  const fields = { ...saved, signature: s.signature };
  const [draft, setDraft] = useState<typeof fields | null>(null);
  const form = draft ?? fields;

  const dirty = (Object.keys(fields) as (keyof typeof fields)[]).some(
    (key) => form[key] !== fields[key],
  );
  const update = (patch: Partial<typeof form>) =>
    setDraft((f) => ({ ...(f ?? fields), ...patch }));
  function save() {
    const { signature, ...rest } = form;
    const sender = rest.sender.trim();
    if (!sender) return;
    change((d) => {
      d.preferences.mail = { ...rest, sender };
      d.signature = signature;
    });
    setDraft(null);
    toast.success("Mailbox settings saved");
  }
  if (saved.archived)
    return (
      <Page title="Settings" description={owner.email}>
        <Section title="Mailbox removed">
          <Row
            label="Your mail is hidden"
            description="The demo kept a copy in this browser."
          >
            <Btn
              onClick={() => {
                setDraft(null);
                setPreferences("mail", { archived: false });
                go("mail/inbox");
              }}
            >
              Restore mailbox
            </Btn>
          </Row>
        </Section>
      </Page>
    );
  return (
    <div className="o-area-workspace demo-mail-settings">
      <PageFrame
        head={
          <div className="o-ws-top">
            <PageHead title="Settings" description={owner.email} />
          </div>
        }
        dock={
          dirty && (
            <div className="demo-mail-save">
              <p role="status">
                {form.sender.trim()
                  ? "You have unsaved changes."
                  : "Enter a sender name to save."}
              </p>
              <div className="demo-actions">
                <Btn onClick={() => setDraft(null)}>Discard</Btn>
                <Btn
                  variant="primary"
                  disabled={!form.sender.trim()}
                  onClick={save}
                >
                  Save changes
                </Btn>
              </div>
            </div>
          )
        }
      >
        <Section
          title="General"
          description="How this mailbox signs the mail it sends."
        >
          <Row
            field
            label="Sender name"
            htmlFor="mail-sender"
            description="Shown as the From name."
          >
            <input
              id="mail-sender"
              autoComplete="off"
              className="o-input"
              maxLength={65}
              required
              value={form.sender}
              onChange={(e) => update({ sender: e.target.value })}
            />
          </Row>
          <Row
            field
            label="Address"
            description="Set when the mailbox was created."
            htmlFor="mail-address"
          >
            <input
              className="o-input demo-mail-address"
              id="mail-address"
              value={owner.email}
              readOnly
            />
          </Row>
        </Section>
        <Section
          title="Signature"
          description="Added under new messages, replies and forwards."
        >
          <SettingSwitch
            label="Use a signature"
            checked={form.useSignature}
            onChange={(useSignature) => update({ useSignature })}
          />
          <Row label="Signature" field htmlFor="mail-signature">
            <textarea
              className="o-input"
              id="mail-signature"
              rows={4}
              maxLength={500}
              value={form.signature}
              disabled={!form.useSignature}
              onChange={(e) => update({ signature: e.target.value })}
            />
          </Row>
        </Section>
        <Section
          title="Agent"
          description="How the agent writes for this mailbox. Leave empty for the default."
        >
          <SettingSwitch
            label="Draft replies automatically"
            description="Prepare a draft for each incoming message. You review it before sending."
            checked={form.automatic}
            onChange={(automatic) => update({ automatic })}
          />
          <Row
            field
            label="Agent instructions"
            htmlFor="mail-instructions"
            description="Try “Keep it short and friendly” with the sample email."
          >
            <textarea
              className="o-input"
              id="mail-instructions"
              rows={5}
              maxLength={1200}
              value={form.instructions}
              placeholder="How should replies sound?"
              onChange={(e) => update({ instructions: e.target.value })}
            />
            {form.instructions && (
              <Btn variant="quiet" onClick={() => update({ instructions: "" })}>
                Reset to default
              </Btn>
            )}
          </Row>
          <Row
            label="Sample email"
            description={
              dirty
                ? "Save changes to try your settings."
                : !mailboxReady(s)
                  ? "Reconnect Gmail below to try a sample."
                  : "Mara from Larkspur Café asks for a staff tasting."
            }
          >
            <Btn
              disabled={dirty || !mailboxReady(s)}
              onClick={() => {
                let id: string | undefined;
                change((d) => {
                  id = incomingSample(d);
                });
                if (id) go("mail/inbox/" + id);
              }}
            >
              Simulate incoming email
            </Btn>
          </Row>
        </Section>
        <Section title="Gmail">
          <GoogleLink id="mail" label="Gmail" />
        </Section>
        <Section title="Appearance">
          <ThemeRow />
        </Section>
        <Section title="Keyboard shortcuts">
          <Row label="Compose">C</Row>
          <Row label="Search mail">/</Row>
          <Row label="Reply">R</Row>
          <Row label="Next or previous conversation">J or K</Row>
          <Row
            label="Search"
            description="Try from:mara, subject:samples, label:Wholesale or is:unread."
          >
            <Btn onClick={() => go("mail/inbox?q=is%3Aunread")}>
              View unread
            </Btn>
          </Row>
        </Section>
        <Section title="Danger zone">
          <ArchiveRow
            label="Delete mailbox"
            description="Hide this mailbox and its mail until you restore it."
            confirmLabel="Delete mailbox"
            onConfirm={() => {
              setDraft(null);
              setPreferences("mail", { archived: true });
            }}
          />
        </Section>
      </PageFrame>
    </div>
  );
}
