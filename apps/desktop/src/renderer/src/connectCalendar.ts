// "Connect Google Calendar" from Home and Settings: a click always shows something. The browser
// opens and main's snapshot says "waiting" (the card draws it), or a notice says why nothing opened.

import { bridge } from "./bridge";
import { connectRefusal } from "./calendar";
import { cleanError } from "./errors";
import { notify } from "./notice";

export function connectCalendar(): void {
  void bridge["calendar:connect"]().then(
    (result) => {
      if (result.opened) return;
      const { text, tone } = connectRefusal(result.reason);
      notify(text, tone);
    },
    (e: unknown) => notify(`Couldn't start connecting Google Calendar. ${cleanError(e)}`, "error"),
  );
}

/** For an admin: the Gateway page where a Google client is added. */
export function openCalendarSetup(): void {
  void bridge["calendar:openSetup"]().then(
    (opened) => {
      if (!opened) notify("Open your Every App Gateway and go to Settings → Integrations → Providers.", "info");
    },
    (e: unknown) => notify(`Couldn't open your browser. ${cleanError(e)}`, "error"),
  );
}
