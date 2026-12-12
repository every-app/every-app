// Every App for Mac: the menus, popovers and confirmations, opened in the desktop playground.
// Run it like desktop-survey.mjs. A control that isn't found leaves the scene as it is: check
// the shots. Names are anchored: "Shared" and "Template" would also match the sidebar's rows.
const open =
  (role, name, nth = 0) =>
  async (page) => {
    const target = page.getByRole(role, { name }).locator("visible=true");
    if (await target.count()) {
      await target.nth(nth).click();
      await page.waitForTimeout(500);
    }
  };
const steps =
  (...all) =>
  async (page) => {
    for (const step of all) await step(page);
  };
const s = (name, scene, run) => ({ name, path: `/?scene=${scene}&bare`, height: 720, run });

export default [
  s("meeting-menu", "meeting-after", open("button", "More actions", 0)),
  s("meeting-delete", "meeting-after", steps(open("button", "More actions", 0), open("menuitem", "Delete meeting"))),
  // The share scenes open their popover themselves.
  s("meeting-share-off", "meeting-share", open("button", "Turn off")),
  s("meeting-share-new", "meeting-after", open("button", /^Share$/)),
  s("meeting-guests", "meeting-after", open("button", / guests$/)),
  s("meeting-folder", "meeting-before", open("button", /^Add to folder$/)),
  s("meeting-template", "meeting-before", open("button", /^Template:/)),
  s("folder-menu", "folder", open("button", "Folder options")),
  s("templates-menu", "templates", open("button", "More actions", 0)),
  s("palette-open", "palette"),
];
