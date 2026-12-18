import { describe, expect, it } from "vitest";
import { seed } from "../src/data/seed";
import { displayMoney } from "../src/data/preferences";
import {
  connectApp,
  setConnection,
  reconnectCount,
  revokeConnectionAccess,
  calendarLinked,
} from "../src/settings/workspace";
import {
  incomingSample,
  mailboxReady,
  newDraft,
  sendDraft,
  signatureOf,
  suggestReply,
} from "../src/mail/actions";

describe("Settings inside apps", () => {
  it("does not share defaults, paths or domains between visitors", () => {
    const a = seed(),
      b = seed();
    a.preferences.analytics.blockedPaths.push("/hidden");
    a.preferences.crm.otherDomains.push("shop.coffee.example");
    a.preferences.scribe.keyChoice = "fn";
    expect(b.preferences.analytics.blockedPaths).toEqual(["/staff"]);
    expect(b.preferences.crm.otherDomains).toEqual([]);
    expect(b.preferences.scribe.keyChoice).toBe("rightCommand");
  });
  it("reports estimated costs at fixed rates without changing deals", () => {
    const s = seed(),
      amount = s.deals[0].value;
    expect(displayMoney(100, "CAD")).toBe("CA$135");
    expect(displayMoney(1.5, "EUR", 2)).toBe("€1.38");
    expect(displayMoney(3.25, "invalid", 2)).toBe("$3.25");
    displayMoney(amount, "EUR");
    expect(s.deals[0].value).toBe(amount);
  });
  it("keeps the same linked account through disconnect and reconnect", () => {
    const w = seed().workspace;
    const count = w.accounts.length;
    const connect = () =>
      connectApp(w, "crm-google", "google", "crm", "Google email and calendar");
    connect();
    const audit = w.audit.length;
    connect();
    expect(w.audit.length).toBe(audit);
    expect(w.accounts.length).toBe(count + 1);
    setConnection(w, "crm-google", false);
    expect(w.accounts.find((a) => a.id === "mail")?.linked).toBe(true);
    connect();
    expect(w.accounts.length).toBe(count + 1);
    expect(w.accounts.at(-1)).toMatchObject({
      linked: true,
      user: "ellis",
      apps: ["crm"],
    });
    expect(
      w.providers
        .find((p) => p.id === "google")
        ?.apps.filter((app) => app === "crm"),
    ).toHaveLength(1);
  });
  it("shows the reconnect count until access is restored for the affected app", () => {
    const w = seed().workspace;
    revokeConnectionAccess(w, "calendar", "scribe");
    expect(reconnectCount(w)).toBe(1);
    expect(calendarLinked(w)).toBe(false);
    expect(w.accounts.find((a) => a.id === "mail")?.linked).toBe(true);
    setConnection(w, "calendar", true);
    expect(reconnectCount(w)).toBe(0);
    expect(calendarLinked(w)).toBe(true);
  });
  it("requires a configured demo provider for new accounts", () => {
    const w = seed().workspace;
    connectApp(w, "crm-microsoft", "microsoft", "crm", "Email");
    expect(w.accounts.some((a) => a.id === "crm-microsoft")).toBe(false);
  });
  it("leaves a manual reply in Drafts while Gmail is unavailable or deleted", () => {
    const s = seed();
    const draft = newDraft({
      to: "coffee@barista.example",
      body: "The tasting is on.",
    });
    s.drafts.unshift(draft);
    const count = s.threads.length;
    setConnection(s.workspace, "mail", false);
    expect(mailboxReady(s)).toBe(false);
    expect(incomingSample(s)).toBeUndefined();
    expect(sendDraft(s, draft.id)).toBeUndefined();
    setConnection(s.workspace, "mail", true);
    s.preferences.mail.archived = true;
    expect(sendDraft(s, draft.id)).toBeUndefined();
    expect(s.threads).toHaveLength(count);
    expect(s.drafts[0]).toEqual(draft);
  });
  it("saves sender and signature with the message so history stays unchanged", () => {
    const s = seed();
    const draft = newDraft({
      to: "coffee@barista.example",
      body: "We’re ready.",
    });
    s.drafts.unshift(draft);
    s.preferences.mail.sender = "Finch & Fern";
    s.signature = "The roasting team";
    sendDraft(s, draft.id);
    s.preferences.mail.sender = "Someone else";
    s.signature = "New signature";
    expect(s.threads[0].messages[0]).toMatchObject({
      fromName: "Finch & Fern",
      signature: "The roasting team",
      body: "We’re ready.",
    });
  });
  it("only creates automatic replies when enabled and never duplicates the signature", () => {
    const s = seed();
    const count = s.drafts.length;
    incomingSample(s);
    expect(s.drafts).toHaveLength(count);
    s.preferences.mail.automatic = true;
    s.preferences.mail.instructions = "Brief and friendly";
    s.signature = "Ellis · Coffee";
    const id = incomingSample(s);
    const draft = s.drafts[0];
    expect(draft).toMatchObject({
      threadId: id,
      to: s.threads[0].address,
      body: "Hey Mara,\n\nThursday works for us.\n\nEllis · Coffee",
    });
    expect(s.threads[0].messages).toHaveLength(1);
    sendDraft(s, draft.id);
    expect(s.threads[0].messages[1].signature).toBeUndefined();
    s.preferences.mail.useSignature = false;
    expect(signatureOf(s)).toBe("");
    expect(suggestReply(s, s.threads[0])).toBe(
      "Hey Mara,\n\nThursday works for us.",
    );
  });
});
