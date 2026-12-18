import assert from "node:assert/strict";

// Exercise the app settings through the same sidebar a visitor uses. Every
// test runs under the request, permission, clipboard and storage guards.
export async function appSettingsJourney({
  page,
  phone,
  press,
  click,
  by,
  button,
  field,
  dialog,
  visible,
  see,
  step,
  read,
  goto,
  shot,
  reset,
}) {
  const drawer = async () => {
    if (phone) await press("Toggle sidebar");
  };
  const closed = async () => {
    if (phone)
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .waitFor({ state: "hidden" });
  };
  const openSettings = async (app) => {
    await goto(app);
    await drawer();
    await click(by("link", "Settings"));
    await closed();
  };
  const toggle = (label) => click(by("switch", label));
  const pick = (label, value) => by("combobox", label).selectOption(value);
  const nav = (label) => click(by("link", label));
  const confirm = async (label) => {
    await press(label, dialog);
    await dialog.waitFor({ state: "hidden" });
  };
  const stored = async () => (await read()).preferences;
  const linked = async (id) =>
    (await read()).workspace.accounts.find((a) => a.id === id)?.linked;
  const original = await read();
  await press("Skip intro");
  await openSettings("crm");
  await toggle("Deals");
  await drawer();
  assert.equal(await by("link", "Deals").count(), 0);
  if (phone) {
    await page.keyboard.press("Escape");
    await closed();
  }
  await goto("crm/deals");
  await see("Deals are turned off");
  await click(button("Turn on deals in Settings"));
  await toggle("Deals");
  await press("USD · Edit");
  await pick("Report totals in", "CAD");
  await press("Preview export");
  await see("Export preview");
  await confirm("Done");
  await nav("Connections");
  await press("Connect Google");
  assert.equal(await linked("crm-google"), true);
  await nav("Tracking");
  await press("Verify installation");
  await see("Verified on the demo website");
  await press("Add domain");
  await field("Domain", dialog).fill("shop.finchandfern.example");
  await confirm("Add domain");
  await toggle("Pause tracking");
  await page.reload();
  await see("Tracking paused");
  assert.equal((await stored()).crm.currency, "CAD");
  await see("shop.finchandfern.example");
  await goto("connections/accounts");
  await press("Actions for Google email and calendar");
  await click(by("menuitem", "Disconnect"));
  await confirm("Disconnect");
  await goto("crm/settings/connections");
  await visible(button("Connect Google"));
  step(
    "CRM hides and restores Deals, changes currency and tracking rules, and reflects account revocation",
  );

  await openSettings("mail");
  await field("Sender name").fill("Ellis at Finch & Fern");
  await by("textbox", "Signature").fill("Ellis · Roasting team");
  await toggle("Draft replies automatically");
  await field("Agent instructions").fill("Keep it short and friendly.");
  await press("Save changes");
  await press("Simulate incoming email");
  await press("Continue draft");
  assert.equal(
    await field("Message", dialog).inputValue(),
    "Hey Mara,\n\nThursday works for us.\n\nEllis · Roasting team",
  );
  await visible(dialog.getByText(/From Ellis at Finch/));
  await shot("auto-draft");
  await confirm("Save draft");
  await goto("mail/settings");
  await press("Disconnect");
  await confirm("Disconnect");
  assert.equal(await linked("mail"), false);
  assert.ok(await button("Simulate incoming email").isDisabled());
  await press("Reconnect");
  await press("Delete mailbox");
  await confirm("Delete mailbox");
  await press("Restore mailbox");
  await visible(button("Compose"));
  assert.equal((await read()).drafts.length, original.drafts.length + 1);
  step(
    "OpenMail sender, signature, agent instructions, automatic draft, disconnect and local restore",
  );

  await openSettings("scribe");
  await toggle("Floating recorder");
  await toggle("Record shortcut");
  await click(by("radio", "My own server"));
  await visible(dialog);
  assert.equal(await field("Server address").count(), 0);
  await confirm("Done");
  await click(by("radio", "On this Mac"));
  await click(page.locator('a[href="#/scribe/settings?model=demo"]'));
  await confirm("Done");
  await press("Delete");
  await press(/^Delete [0-9]/);
  await goto("scribe/home");
  await click(button("Take notes").first());
  await see("Choose a speech model before recording.");
  assert.equal((await read()).meetings.length, original.meetings.length);
  await goto("scribe/settings");
  await press("Download");
  await see("Try a sample audio check. Your microphone stays off.");
  await press("Start check");
  await visible(button("Check again"));
  await visible(by("list", "Microphone and Mac audio"));
  await see("Sample check complete. Your microphone stayed off.");
  await shot("audio");
  const mac = (await stored()).scribe;
  assert.equal(mac.floating, false);
  assert.equal(mac.shortcut, true);
  assert.equal(mac.modelReady, true);
  assert.equal(mac.transcriber, "local");
  step(
    "Mac preferences, simulated transcription model and audio test, no credentials or device access",
  );

  await goto("analytics/settings");
  await press("Rename");
  await field("Site name", dialog).fill("Finch & Fern Roastery");
  await confirm("Save");
  await toggle("Public dashboard");
  await press("Edit path");
  await field("Link path", dialog).fill("fern-lab");
  await confirm("Save");
  await see("/share/fern-lab");
  await press("Preview dashboard");
  await press(/^Visits/, dialog);
  await confirm("Done");
  await toggle("Track URL hash");
  await press("Blocking rules");
  await press("Add path");
  await field("Path", dialog).fill("/wholesale");
  await confirm("Add path");
  await press("View installation");
  await press("Test tracking", dialog);
  await see("Sample visit blocked by a path rule");
  await confirm("Done");
  await press("Delete site");
  await confirm("Delete site");
  await press("Restore site");
  assert.equal((await stored()).analytics.trackHash, true);
  step(
    "OpenAnalytics dashboard preview, tracking options, path blocking and site restore",
  );

  await goto("seo/dashboard");
  await drawer();
  await press("Site menu");
  await click(by("menuitem", "Project settings"));
  await closed();
  await see("Finch & Fern Roastery");
  await pick("Market", "Canada");
  await nav("Integrations");
  await press("Disconnect");
  await confirm("Disconnect");
  assert.equal(await linked("search"), false);
  await press("Connect");
  assert.equal(await linked("ga4"), true);
  await goto("seo/insights");
  await press("Reconnect");
  await press("Reconnect");
  assert.equal(await linked("search"), true);
  await toggle("Show this project in another dashboard");
  await see("/embed/finch-and-fern/dashboard");
  await nav("General");
  await press("Archive");
  await confirm("Archive");
  await press("Restore project");
  await openSettings("seo");
  await pick("Distance unit", "Kilometers");
  await pick("Currency", "EUR");
  await page.reload();
  await visible(button("Open Every App"));
  assert.equal((await stored()).seo.market, "Canada");
  assert.equal((await stored()).seo.currency, "EUR");
  await press("Open Every App");
  await visible(by("heading", "Linked accounts"));
  step(
    "OpenSEO project and personal settings, shared site, account status and archive recovery",
  );
  await reset();
  const clean = await read();
  assert.deepEqual(clean.preferences, original.preferences);
  assert.equal(clean.signature, original.signature);
  assert.equal(clean.threads.length, original.threads.length);
  assert.equal(
    clean.workspace.accounts.length,
    original.workspace.accounts.length,
  );
  assert.equal(clean.siteName, original.siteName);
  step(
    "reset restores all app preferences, sample records, linked accounts and shared site",
  );
}
