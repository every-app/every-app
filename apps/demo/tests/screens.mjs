// Run from the repository root with the design-pass check or shoot scripts.
// Each shot starts in a new page. The scripts share storage within a role.
const view = (name, path, run, as) => ({
  name,
  path: "/#/" + path,
  wait: 60,
  run,
  as,
});
const click = (page, name) =>
  page
    .getByRole("button", { name, exact: true })
    .first()
    .click({ timeout: 3000 });
async function openSidebar(page) {
  if (page.viewportSize().width < 768) await click(page, "Toggle sidebar");
}
async function settingsDrawer(page) {
  await openSidebar(page);
  await page.getByRole("navigation", { name: "Settings" }).waitFor();
}
async function installTracker(page) {
  if (await page.getByRole("button", { name: "Build app" }).count()) {
    await click(page, "Build app");
    await click(page, "Add to workspace");
  } else {
    await page.evaluate(() => {
      location.hash = "/outreach";
    });
  }
  await page.waitForSelector(".demo-pitch");
}
export default [
  ...["welcome", "custom-app", "hosting", "agent-request"].map((name, index) =>
    view(
      name,
      "",
      async (page) => {
        for (let i = 0; i < index; i++) await click(page, "Next");
      },
      "intro",
    ),
  ),
  view("all-apps", "", async (page) => {
    if (await page.getByText("Skip intro").isVisible())
      await click(page, "Skip intro");
  }),
  view("setup-copied", "crm", async (page) => {
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async () => {} },
      }),
    );
    await click(page, "Copy prompt");
    await page.getByText("Copied").waitFor();
  }),
  view("setup-manual", "mail", async (page) => {
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", { value: undefined }),
    );
    await click(page, "Copy prompt");
  }),
  view("licenses", "admin/apps", async (page) => {
    await click(page, "About this demo");
    await page.getByText("Software licenses").click();
  }),
  view("switcher", "crm", (page) => click(page, "Switch apps")),
  view("directory", "directory"),
  view("workspace", "admin/apps"),
  view("connections", "connections/accounts"),
  view("mcp-details", "connections/accounts", async (page) => {
    await click(page, "Actions for ElevenLabs");
    await page.getByRole("menuitem", { name: "View details" }).click();
  }),
  view("mcp-apps", "admin/apps", async (page) => {
    await page
      .getByRole("button", { name: "Actions for Stripe" })
      .scrollIntoViewIfNeeded();
  }),
  view("settings-sidebar", "connections/accounts", settingsDrawer),
  view("settings-bottom", "admin/activity", settingsDrawer),
  view("workspace-menu", "admin/general", async (page) => {
    await openSidebar(page);
    await click(page, "Switch organization");
  }),
  view("account-menu", "admin/general", async (page) => {
    await openSidebar(page);
    await click(page, "Open account menu");
  }),
  view("connection-details", "connections/accounts", async (page) => {
    await click(page, "Actions for Google Calendar");
    await page.getByRole("menuitem", { name: "View details" }).click();
  }),
  view(
    "reconnect-badge",
    "connections/accounts",
    async (page) => {
      const action = page.getByRole("button", {
        name: "Actions for Google Calendar",
      });
      await action.click();
      await page.getByRole("menuitem", { name: "View details" }).click();
      const remove = page.getByRole("button", {
        name: "Remove OpenScribe's access",
      });
      await page
        .getByRole("heading", { name: "Apps that can use it" })
        .waitFor();
      if (await remove.count()) {
        await remove.click();
        await click(page, "Remove access");
      } else await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.getByRole("alertdialog").waitFor({ state: "hidden" });
      await openSidebar(page);
      await page
        .getByRole("link", { name: /Linked accounts.*1.*to reconnect/ })
        .waitFor({ timeout: 3000 });
    },
    "reconnect",
  ),
  view("agents", "connections/agents"),
  view("connect-agent", "connections/agents", (page) =>
    click(page, "Connect an agent"),
  ),
  view("devices", "connections/devices"),
  view("tokens", "admin/tokens"),
  view("new-token", "admin/tokens", (page) => click(page, "New token")),
  view("general", "admin/general"),
  view("rename", "admin/general", (page) => click(page, "Rename")),
  view("sharing", "admin/general", (page) => click(page, "View reports")),
  view("members", "admin/users"),
  view("invite", "admin/users", (page) => click(page, "Invite member")),
  view("member-actions", "admin/users", (page) =>
    click(page, "Actions for rae@openseo.example"),
  ),
  view("groups", "admin/groups"),
  view("new-group", "admin/groups", (page) => click(page, "New group")),
  view("group-members", "admin/groups", async (page) => {
    await click(page, "Actions for Backlink outreach");
    await page.getByRole("menuitem", { name: "Manage members" }).click();
  }),
  view("sign-in", "admin/sign-in"),
  view("app-access", "admin/apps", (page) =>
    page.getByRole("button", { name: /Manage access to OpenCRM$/ }).click(),
  ),
  view("mcp", "admin/apps", (page) => click(page, "Add MCP server")),
  view("providers", "admin/providers"),
  view("provider-setup", "admin/providers", (page) => click(page, "Set up")),
  view("member-accounts", "admin/member-accounts"),
  view("events", "admin/events"),
  view("subscription", "admin/events", (page) =>
    click(page, "Add subscription"),
  ),
  view("usage", "admin/usage"),
  view("default-cap", "admin/usage", (page) =>
    click(page, "Edit the default monthly cap"),
  ),
  view("activity", "admin/activity"),
  view("audit-log", "admin/activity?view=audit"),
  view("crm-currencies", "crm/settings", async (page) => {
    await click(page, "USD · Edit");
    await page
      .getByRole("combobox", { name: "Report totals in" })
      .scrollIntoViewIfNeeded();
  }),
  view(
    "mail-edit",
    "mail/settings",
    async (page) => {
      await page
        .getByLabel("Sender name", { exact: true })
        .fill("Ellis at OpenSEO");
      await page.getByRole("button", { name: "Save changes" }).waitFor();
    },
    "sender",
  ),
  view(
    "mail-agent",
    "mail/settings",
    async (page) => {
      await page
        .getByLabel("Agent instructions", { exact: true })
        .fill("Keep it short and friendly");
      await page
        .getByRole("switch", { name: "Draft replies automatically" })
        .click();
      await page
        .getByRole("button", { name: "Simulate incoming email" })
        .scrollIntoViewIfNeeded();
    },
    "auto",
  ),
  view(
    "scribe-local",
    "scribe/settings",
    async (page) => {
      await page.getByRole("radio", { name: "On this Mac" }).click();
      await page
        .getByText("Demo English", { exact: false })
        .first()
        .scrollIntoViewIfNeeded();
    },
    "local",
  ),
  view(
    "scribe-audio",
    "scribe/settings",
    async (page) => {
      await click(page, "Start check");
      await page
        .getByRole("button", { name: "Check again" })
        .waitFor({ timeout: 4200 });
      await page
        .getByRole("list", { name: "Microphone and Mac audio" })
        .scrollIntoViewIfNeeded();
    },
    "audio",
  ),
  view(
    "site-preview",
    "analytics/settings",
    async (page) => {
      const share = page.getByRole("switch", { name: "Public dashboard" });
      if (!(await share.isChecked())) await share.click();
      await click(page, "Preview dashboard");
    },
    "dashboard",
  ),
  view("site-advanced", "analytics/settings", async (page) => {
    await click(page, "Blocking rules");
    await page
      .getByRole("button", { name: "Add path" })
      .scrollIntoViewIfNeeded();
  }),
  view("crm-settings", "crm/settings"),
  view("crm-connections", "crm/settings/connections"),
  view("crm-tracking", "crm/settings/tracking"),
  view("mail-settings", "mail/settings"),
  view("scribe-settings", "scribe/settings"),
  view("seo-settings", "seo/settings"),
  view("seo-integrations", "seo/settings/integrations"),
  view("seo-personal", "seo/settings/account"),
  view("contacts", "crm/contacts"),
  view("contact-sheet", "crm/contacts/mara"),
  view("contact-new", "crm/contacts", (page) => click(page, "New contact")),
  view("contact-empty", "crm/contacts?q=nobody"),
  view("companies", "crm/companies"),
  view("deals", "crm/deals"),
  view("deal-sheet", "crm/deals/deal-mara"),
  view("customize-crm", "crm/deals?customize=tasks", undefined, "crm-preview"),
  view(
    "custom-deals",
    "crm/deals?customize=tasks",
    (page) => click(page, "Apply change"),
    "crm-changed",
  ),
  view("tasks", "crm/tasks"),
  view("crm-overview", "crm/overview"),
  view("inbox", "mail/inbox"),
  view("thread", "mail/inbox/mara"),
  view("drafts", "mail/drafts"),
  view("compose", "mail/inbox?compose=new"),
  view("meetings", "scribe/home"),
  view(
    "recording",
    "scribe/home",
    async (page) => {
      await click(page, "Take notes");
      await page
        .getByLabel("Your notes", { exact: true })
        .fill("Prepare a link for Mara.");
    },
    "recording",
  ),
  view("meeting", "scribe/meeting/mara"),
  view(
    "share",
    "scribe/meeting/mara",
    async (page) => {
      // The Mac screen changes the button label after creating a link in
      // the previous viewport of this same browser context.
      await page.getByRole("button", { name: /^Shared?$/ }).click();
      if (await page.getByRole("button", { name: "Create link" }).count())
        await click(page, "Create link");
      await page.getByRole("textbox", { name: "Public link" }).waitFor();
    },
    "share",
  ),
  view("transcript", "scribe/meeting/mara?tab=transcript"),
  view("templates", "scribe/templates"),
  view(
    "calendar-off",
    "connections/accounts",
    async (page) => {
      await click(page, "Actions for Google Calendar");
      const disconnect = page.getByRole("menuitem", {
        name: "Disconnect",
        exact: true,
      });
      await page.getByRole("menuitem", { name: "View details" }).waitFor();
      if (await disconnect.isVisible()) {
        await disconnect.click();
        await click(page, "Disconnect");
        await page.getByRole("alertdialog").waitFor({ state: "hidden" });
      } else await page.keyboard.press("Escape");
      await page.evaluate(() => {
        location.hash = "/scribe/home";
      });
      await page
        .getByRole("button", { name: "Connect Google Calendar" })
        .waitFor({ timeout: 3000 });
    },
    "no-calendar",
  ),
  view("analytics", "analytics/overview"),
  view("page-traffic", "analytics/overview?page=%2Fbacklink-checker&days=7"),
  view("funnels", "analytics/funnels"),
  view("realtime", "analytics/realtime"),
  view("reports", "analytics/reports"),
  view("traffic-inbox", "analytics/inbox"),
  view("site-settings", "analytics/settings"),
  view("dashboard", "seo/dashboard"),
  view("research", "seo/keywords"),
  view("keyword-sheet", "seo/keywords?kw=backlink+checker"),
  view("rankings", "seo/rank-tracking"),
  view("insights", "seo/insights"),
  view("opportunities", "seo/opportunities"),
  view("brief", "seo/briefs?new=backlink+checker"),
  view("audit", "seo/audit"),
  view("domain", "seo/domain"),
  view("builder", "build"),
  view("app-preview", "build", (page) => click(page, "Build app")),
  view("outreach", "build", installTracker, "installed"),
  view(
    "pitch-prepared",
    "build",
    async (page) => {
      await installTracker(page);
      await click(page, "Prepare pitch");
      await page.getByRole("button", { name: "View pitches" }).waitFor();
    },
    "pitch-prepared",
  ),
  view(
    "new-pitch",
    "build",
    async (page) => {
      await installTracker(page);
      await click(page, "New pitch");
    },
    "request",
  ),
  view(
    "prepared-pitches",
    "build",
    async (page) => {
      await installTracker(page);
      const row = page
        .locator(".demo-pitch")
        .filter({ hasText: "Stack Weekly" });
      if (await row.count())
        await row.getByRole("button", { name: "Prepare pitch" }).click();
      await page.evaluate(() => {
        location.hash = "/outreach/prepared";
      });
      await page.waitForSelector(".demo-pitch");
    },
    "sent",
  ),
  view("reset", "", async (page) => {
    if (await page.getByText("Skip intro").isVisible())
      await click(page, "Skip intro");
    await page
      .getByRole("button", { name: /^Reset/ })
      .first()
      .click({ timeout: 3000 });
  }),
];
