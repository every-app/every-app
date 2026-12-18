import assert from "node:assert/strict";

// Called in the same isolated, network-denying contexts as the five apps.
// Start with a saved workspace from the previous build, then reset all edits.
export async function settingsJourney({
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
  const visibleText = (label) =>
    visible(page.getByText(label, { exact: true }).filter({ visible: true }));
  const drawer = async () => {
    if (phone) await press("Toggle sidebar");
  };
  const link = (text, root) => click(by("link", text, root));
  const menu = (text) => click(by("menuitem", text));
  const choose = async (label, value) => {
    await click(by("combobox", label));
    await click(by("option", value));
  };
  const actions = async (name, action) => {
    await press("Actions for " + name);
    await menu(action);
  };
  const nav = by("navigation", "Settings");
  const title = (label) => visible(by("heading", label));
  const settings = async (label) => {
    await drawer();
    await link(label, nav);
    if (phone) await nav.waitFor({ state: "hidden" });
    await title(label);
    if (!phone)
      assert.equal(
        await nav.locator('[aria-current="page"]').innerText(),
        label,
      );
  };
  const store = async () => (await read()).workspace;
  const finishModal = async (label) => {
    await press(label, dialog);
    await dialog.waitFor({ state: "hidden" });
  };
  const tabs = by("navigation", "Integrations");
  const tab = async (text) => {
    await link(text, tabs);
    await visible(
      tabs.locator('[aria-current="page"]').filter({ hasText: text }),
    );
    if (!phone)
      assert.equal(
        await nav.locator('[aria-current="page"]').innerText(),
        "Integrations",
      );
  };
  await press("Skip intro");
  const start = await read();
  await page.evaluate(() => {
    const key = "everyapp-demo:v3";
    const old = JSON.parse(localStorage.getItem(key));
    delete old.pinDefaultsVersion;
    old.pinned = ["crm", "mail", "scribe"];
    delete old.workspace;
    delete old.preferences;
    old.calendar = false;
    old.contacts[0].name = "June Park";
    localStorage.setItem(key, JSON.stringify(old));
  });
  await page.reload();
  await visible(by("link", "Open OpenCRM"));
  const migrated = await read();
  assert.equal(migrated.contacts[0].name, "June Park");
  assert.equal(migrated.session, start.session);
  assert.deepEqual(migrated.pinned, ["analytics", "seo", "mail"]);
  assert.equal(
    migrated.workspace.accounts.find((a) => a.id === "calendar").linked,
    false,
  );
  assert.equal(migrated.calendar, undefined);
  assert.deepEqual(migrated.preferences, start.preferences);
  await drawer();
  assert.equal(await button("Talk with Ben").count(), 0);
  assert.equal(
    await page.getByText("Manage workspace", { exact: true }).count(),
    0,
  );
  await link("Settings");
  await title("Linked accounts");
  await drawer();
  const expected = [
    "Linked accounts",
    "Agents",
    "Devices",
    "Access tokens",
    "General",
    "Members",
    "Groups",
    "Sign-in",
    "Installed apps",
    "Integrations",
    "Usage & limits",
    "Activity log",
  ];
  assert.deepEqual(await nav.getByRole("link").allTextContents(), expected);
  if (phone)
    assert.ok((await nav.getByRole("link").first().boundingBox()).height >= 44);
  await shot("settings");
  await press("Open account menu");
  await visible(by("menuitem", "Documentation"));
  await visible(by("menuitem", "Discord"));
  await visible(by("menuitem", "Sign out"));
  await click(page.getByRole("menu").getByText("Dark", { exact: true }));
  await page.waitForSelector('[data-theme="everyapp-dark"]');
  if (!(await by("menuitem", "Documentation").isVisible()))
    await press("Open account menu");
  await menu("Documentation");
  await finishModal("Done");
  await drawer();
  await press("Switch organization");
  await menu("Workspace settings");
  await title("General");
  await press("Rename");
  await field("Name", dialog).fill("Fern Coffee Lab");
  await finishModal("Save");
  await press("Turn on");
  await press("View reports");
  await see("The next report");
  await page.reload();
  await visibleText("Fern Coffee Lab");
  assert.equal((await store()).reports, true);
  await drawer();
  await link("Back to apps");
  await visible(by("link", "Open OpenCRM"));
  await drawer();
  await link("Settings");
  await visibleText("Disconnected");
  for (const access of [
    "Read and write",
    "8 permissions",
    "162 permissions",
    "1 permission",
  ])
    await visibleText(access);
  await actions("ElevenLabs", "View details");
  await visible(by("list", "Permissions", dialog));
  assert.equal(
    await by("list", "Permissions", dialog).locator("li").count(),
    8,
  );
  await press("Disconnect", dialog);
  await finishModal("Disconnect");
  await page.reload();
  await actions("ElevenLabs", "Reconnect");
  await finishModal("Reconnect");
  await visibleText("8 permissions");
  await actions("Google Calendar", "Reconnect");
  await finishModal("Reconnect");
  await actions("Google Calendar", "View details");
  await visible(by("heading", "Apps that can use it"));
  await press("Remove OpenScribe's access", dialog);
  await finishModal("Remove access");
  await drawer();
  await visible(by("link", /Linked accounts.*1.*to reconnect/));
  await link("Back to apps");
  await drawer();
  await link(/Settings.*1.*to reconnect/);
  if (phone) await nav.waitFor({ state: "hidden" });
  await actions("Google Calendar", "Reconnect");
  await finishModal("Reconnect");
  assert.equal((await store()).accounts[0].revokedApps, undefined);
  await link("Review member accounts");
  await title("Member accounts");
  await link("Your linked accounts");
  await title("Linked accounts");
  step(
    "migration, full owner sidebar, local calendar, account menu and workspace rename",
  );
  await settings("Agents");
  await press("Connect an agent");
  await dialog.locator('[name="app"]').selectOption("crm");
  await finishModal("Connect agent");
  assert.deepEqual((await store()).agents[0].apps, ["crm"]);
  await actions("Claude Code", "Revoke connection");
  await finishModal("Revoke connection");
  assert.equal((await store()).agents.length, 2);
  await settings("Devices");
  await actions("Every App for Mac", "Sign out");
  await finishModal("Sign out");
  await press("Sign in to demo Mac");
  await visibleText("Every App for Mac");
  await settings("Access tokens");
  await press("New token");
  await field("Name", dialog).fill("Morning report");
  await press("Create token", dialog);
  await title("New personal access token");
  await finishModal("Done");
  await actions("Morning report", "Revoke token");
  await finishModal("Revoke token");
  assert.ok((await store()).tokens[0].revoked);
  step("agent scope and revoke, device sign-out and simulated token lifecycle");
  await settings("Members");
  await press("Invite member");
  await dialog.locator('[name="email"]').fill("sam@finchandfern.example");
  await press("Create invitation", dialog);
  await title("Invite link");
  await finishModal("Simulate joining");
  await actions("sam@finchandfern.example", "Change role to admin");
  assert.equal((await store()).members[0].role, "admin");
  await choose("Filter members by role", "Admin");
  await visibleText("Sam");
  await actions("sam@finchandfern.example", "Change role to member");
  assert.equal((await store()).members[0].role, "member");
  await settings("Groups");
  await press("New group");
  await field("Name", dialog).fill("Roasting");
  await finishModal("Create group");
  await actions("Roasting", "Manage members");
  await click(by("checkbox", /Sam/, dialog));
  await finishModal("Save");
  await actions("Roasting", "Manage apps");
  await click(by("checkbox", "OpenCRM", dialog));
  await finishModal("Save");
  assert.deepEqual((await store()).groups.at(-1).apps, ["crm"]);
  await settings("Sign-in");
  await press("Set up: Microsoft");
  await title("Set up sign-in with Microsoft");
  assert.equal(await dialog.locator("input").count(), 0);
  await finishModal("Done");
  step(
    "local invitation, roles, group membership and app assignments, read-only sign-in",
  );
  await settings("Installed apps");
  await press(/Manage access to OpenCRM$/);
  await see("Access through Roasting");
  await finishModal("Save");
  await actions("OpenCRM", "Edit app");
  await field("App name", dialog).fill("Wholesale CRM");
  await finishModal("Save changes");
  await visibleText("Wholesale CRM");
  await actions("PostHog", "Use from your agent");
  await visible(dialog.getByText(/How many visitors finished/));
  await finishModal("Done");
  await press("Add MCP server");
  await finishModal("Add server");
  await actions("Coffee inventory", "Turn off");
  assert.equal(
    (await store()).mcp.find((m) => m.name === "Coffee inventory").enabled,
    false,
  );
  await actions("OpenAnalytics", "Delete app");
  await finishModal("Delete app");
  await goto("analytics");
  await see("This app was removed");
  await press("Install app");
  await visible(field("Date range"));
  await goto("admin/apps");
  await settings("Integrations");
  await title("Providers");
  for (const name of ["Context", "ElevenLabs", "PostHog", "Stripe"])
    await visible(button("Actions for " + name));
  step(
    "linked MCP accounts, permission details, reconnect, provider list and agent example",
  );
  await press("Turn on");
  await finishModal("Turn on");
  await press("Set up");
  await finishModal("Use demo client");
  assert.ok((await store()).providers.find((p) => p.id === "microsoft").ready);
  await press("Add OAuth provider");
  await press("Add provider", dialog);
  await finishModal("Use demo client");
  await tab("Member accounts");
  await title("Member accounts");
  await tab("Event subscriptions");
  await title("Event subscriptions");
  await press("Add subscription");
  await dialog.locator('[name="channel"]').selectOption("Webhook");
  await finishModal("Add subscription");
  await actions("New teammates", "Send test");
  await see("Deliveries are simulated. Nothing leaves this browser.");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await click(by("switch", "Send events to New teammates"));
  const testSubscription = (await store()).subscriptions.at(-1);
  assert.equal(testSubscription.deliveries.length, 1);
  assert.equal(testSubscription.enabled, false);
  await tab("Providers");
  await shot("integrations");
  step(
    "app access and rename, MCP server, delete and reinstall, all integration tabs and simulated delivery",
  );
  await settings("Usage & limits");
  await press("Change the AI default");
  await by("combobox", "Model", dialog).selectOption(
    "anthropic/claude-sonnet-4",
  );
  await finishModal("Save");
  await press("Edit the default monthly cap");
  await field("Dollars per month", dialog).fill("35");
  await finishModal("Save");
  await actions("OpenSEO", "Edit monthly cap");
  await by("combobox", "Monthly cap", dialog).selectOption("custom");
  await field("Dollars per month", dialog).fill("1");
  await finishModal("Save");
  await page.reload();
  await title("Usage & limits");
  assert.equal((await store()).defaultCap, 35);
  assert.equal((await store()).apps.seo.cap, 1);
  await settings("Activity log");
  await choose("Decision", "Blocked");
  await visibleText("save_keyword");
  await click(page.getByText("Audit", { exact: true }));
  await title("Audit log");
  await choose("Type", "Renamed workspace");
  await visibleText("Fern Coffee Lab");
  await shot("audit");
  await drawer();
  await link("Back to apps");
  await visible(by("link", "Open Wholesale CRM"));
  if (phone) await nav.waitFor({ state: "hidden" });
  await reset();
  const clean = await read();
  assert.equal(clean.workspace.name, start.workspace.name);
  assert.equal(clean.workspace.tokens.length, 1);
  assert.equal(clean.workspace.members.length, 3);
  assert.equal(clean.workspace.subscriptions.length, 1);
  assert.equal(clean.workspace.defaultCap, 50);
  assert.equal(clean.workspace.apps.seo.cap, undefined);
  assert.equal(clean.workspace.accounts[0].linked, true);
  assert.deepEqual(clean.workspace.mcp, start.workspace.mcp);
  assert.equal(clean.contacts[0].name, start.contacts[0].name);
  step(
    "model and cap edits, activity and audit filters, reset restores all demo settings",
  );
}
