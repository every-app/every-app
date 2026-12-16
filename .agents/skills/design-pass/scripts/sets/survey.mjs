// Every page of the Gateway once, signed in as the owner of a seeded local
// Gateway (apps/every-app-gateway/scripts/seed-local.mjs --many), plus the
// pages a member and a signed-out visitor see. `as` picks the person:
// --auth <dir> holds owner.json, admin.json and member.json.
const s = (name, path, extra = {}) => ({ name, path, ...extra });

export default [
  // The pages people open every day
  s("home", "/", { full: true }),
  s("home-list", "/", {
    run: async (page) => {
      const list = page.getByRole("radio", { name: /list view/i });
      if (await list.count()) await list.first().click();
      await page.waitForTimeout(400);
    },
  }),
  s("connections-accounts", "/connections/accounts", { full: true }),
  s("connections-agents", "/connections/agents", { full: true }),
  s("connections-devices", "/connections/devices", { full: true }),
  s("directory", "/directory"),
  // Workspace settings
  s("admin-users", "/admin/users", { full: true }),
  s("admin-sign-in", "/admin/sign-in", { full: true }),
  s("admin-groups", "/admin/groups", { full: true }),
  s("admin-apps", "/admin/apps", { full: true }),
  s("admin-tokens", "/admin/tokens", { full: true }),
  s("admin-providers", "/admin/providers", { full: true }),
  s("admin-member-accounts", "/admin/member-accounts", { full: true }),
  s("admin-usage", "/admin/usage", { full: true }),
  s("admin-activity", "/admin/activity", { full: true }),
  s("admin-audit", "/admin/activity?view=audit", { full: true }),
  s("admin-events", "/admin/events", { full: true }),
  s("admin-general", "/admin/general", { full: true }),
  s("organizations", "/organizations"),
  // A member
  s("member-home", "/", { as: "member" }),
  s("member-admin", "/admin/users", { as: "member" }),
  s("member-connections", "/connections/accounts", { as: "member" }),
  // Signed out
  s("sign-in", "/sign-in", { as: "none" }),
  s("sign-up", "/sign-up", { as: "none" }),
  s("forgot-password", "/forgot-password", { as: "none" }),
  s("reset-password-invalid", "/reset-password", { as: "none" }),
  s("verify-email", "/verify-email?email=new%40example.com", { as: "none" }),
  s("accept-invitation-invalid", "/accept-invitation?id=nope", {
    as: "none",
  }),
  s("setup-done", "/setup", { as: "none" }),
  s("not-found", "/no-such-page"),
  s("install", "/install"),
  s("oauth-consent-invalid", "/oauth/consent"),
  s("oauth-app-access-invalid", "/oauth/app-access"),
];
