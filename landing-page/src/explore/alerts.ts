import { slackWebhook } from "./settings";

type Alert = { kind: "apps" | "skills"; attempts: number; due: number };
export function schedule(
  storage: DurableObjectStorage,
  revision: string,
  kind: Alert["kind"],
) {
  storage.kv.put("alert:" + revision, { kind, attempts: 0, due: Date.now() });
}
// The notification contains only fixed text and a private dashboard link.
// Never send an address, repository contents or submitted text to Slack.
export async function deliver(storage: DurableObjectStorage, webhook?: string) {
  if (!webhook) return;
  let sent = 0;
  const db = storage.kv;
  for (const [id, alert] of db.list<Alert>({ prefix: "alert:" })) {
    if (alert.due > Date.now()) continue;
    if (sent++ >= 10) break;
    // Reserve this alert synchronously before yielding to another submission.
    db.put(id, { ...alert, due: Date.now() + 30000 });
    try {
      if (!slackWebhook.test(webhook)) throw Error();
      const type = alert.kind === "apps" ? "app" : "skill";
      const res = await fetch(webhook, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text:
            "New EveryApp " +
            type +
            " submission · <https://explore-reviews.everyapp.team/#" +
            id.slice(6) +
            "|Review in Explore>",
          unfurl_links: false,
          unfurl_media: false,
        }),
      });
      if (!res.ok) throw Error();
      db.delete(id);
    } catch {
      if (!db.get(id)) continue;
      alert.attempts++;
      alert.due =
        Date.now() +
        Math.min(3600, 30 * 2 ** Math.min(alert.attempts, 7)) * 1000;
      db.put(id, alert);
    }
  }
}
