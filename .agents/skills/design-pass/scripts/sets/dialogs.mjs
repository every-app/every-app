// The Gateway's dialogs, menus and sheets, opened on a seeded local Gateway
// as the owner. A control that isn't found leaves the page as it is, so one
// renamed button doesn't fail the round: check the shots.
const s = (name, path, run, extra = {}) => ({ name, path, run, ...extra });

// Click a control by its accessible name, then let the popup settle.
const open =
  (role, name, nth = 0) =>
  async (page) => {
    const target = page.getByRole(role, { name }).locator("visible=true");
    if (await target.count()) {
      await target.nth(nth).click();
      await page.waitForTimeout(700);
    }
  };

// Phones keep the sidebar in a drawer: open it before using its menus.
const openSidebar = async (page) => {
  if ((page.viewportSize()?.width ?? 1280) >= 768) return;
  await page
    .getByRole("button", { name: /toggle sidebar/i })
    .first()
    .click();
  await page.waitForTimeout(500);
};

const then =
  (...steps) =>
  async (page) => {
    for (const step of steps) await step(page);
  };

export default [
  s("menu-account", "/", then(openSidebar, open("button", /account menu/i))),
  s(
    "menu-organization",
    "/",
    then(openSidebar, open("button", /switch organization/i)),
  ),
  s("menu-app", "/", open("button", /^actions for|more|app menu/i)),
  s("home-search-empty", "/", async (page) => {
    await page.getByRole("searchbox").first().fill("zzz no such app");
    await page.waitForTimeout(500);
  }),
  // OpenMail needs setup locally (its email and Slack aren't set up), and
  // `?setup=<app>` opens its setup dialog, as the perimeter's link does.
  s("dialog-app-setup", "/?setup=inbox", async (page) => {
    await page.waitForTimeout(700);
  }),
  s("dialog-invite-user", "/admin/users", open("button", /invite member/i)),
  s("menu-user", "/admin/users", open("button", /^actions for/i, 1)),
  s("dialog-rename-workspace", "/admin/general", open("button", /^rename$/i)),
  s("dialog-new-group", "/admin/groups", open("button", /new group/i)),
  s("menu-group", "/admin/groups", open("button", /^actions for/i)),
  s("dialog-add-app", "/admin/apps", open("button", /^add app$/i)),
  s("dialog-add-mcp", "/admin/apps", open("button", /add mcp server/i)),
  s("menu-admin-app", "/admin/apps", open("button", /^actions for/i)),
  s("dialog-new-token", "/admin/tokens", open("button", /new token/i)),
  s(
    "dialog-add-provider",
    "/admin/providers",
    open("button", /add oauth provider/i),
  ),
  s("menu-provider", "/admin/providers", open("button", /^actions for/i)),
  s(
    "dialog-add-subscription",
    "/admin/events",
    open("button", /add subscription/i),
  ),
  s("menu-event", "/admin/events", open("button", /^actions for/i)),
  s(
    "dialog-connect-agent",
    "/connections/agents",
    open("button", /connect an agent/i),
  ),
  s("menu-agent", "/connections/agents", open("button", /^actions for/i)),
  s(
    "menu-account-row",
    "/connections/accounts",
    open("button", /^actions for/i),
  ),
];
