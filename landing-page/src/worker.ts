import server from "@tanstack/react-start/server-entry";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { fields, source, url, type Listing } from "./explore/catalog";
import { Catalog } from "./explore/store";
import { Problem, inspect, githubReader } from "./explore/github";
import { submissionsEnabled, type ExploreSettings } from "./explore/settings";
import { reviewer } from "./explore/access";
import { deliver, schedule } from "./explore/alerts";

const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
const denied = () => json({ error: "Access denied." }, 403);
const site = "https://everyapp.com";
const base = "/api/explore/";
const admin = "/explore/admin";
const secret = z.string().regex(/^[a-f0-9]{64}$/);
async function digest(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
type Settings = Env & ExploreSettings;
const decision = z.object({
  action: z.enum(["approve", "reject", "changes", "unlist"]),
  revision: z.string().max(50),
  note: z.string().trim().max(500).default(""),
  reviewed: z.literal(true).optional(),
});
const imageData = z
  .string()
  .max(480000)
  .regex(/^data:image\/webp;base64,UklGR[A-Za-z0-9+/=]+$/);
export class Explore extends DurableObject<Settings> {
  private db = this.ctx.storage.kv;
  private listings = new Catalog(this.db);
  private limit(id: string, max: number) {
    const k = "limit:" + id;
    const minute = Math.floor(Date.now() / 60000);
    const last = this.db.get<{ minute: number; count: number }>(k);
    const count = last?.minute === minute ? last.count + 1 : 1;
    if (count > max)
      throw new Problem("Too many requests. Try again in a minute.");
    this.db.put(k, { minute, count });
  }
  private async wake(at: number) {
    const storage = this.ctx.storage;
    const next = await storage.getAlarm();
    if (next === null || next > at) await storage.setAlarm(at);
  }
  async alarm() {
    const minute = Math.floor(Date.now() / 60000);
    for (const [k, v] of this.db.list<{ minute: number }>({ prefix: "limit:" }))
      if (v.minute < minute) this.db.delete(k);
    this.listings.cleanup();
    await deliver(this.ctx.storage, this.env.EXPLORE_SLACK_WEBHOOK);
    const alerts = this.db.list<{ due: number }>({ prefix: "alert:" });
    let next = Date.now() + 86400000;
    if (this.env.EXPLORE_SLACK_WEBHOOK)
      for (const [, a] of alerts) next = Math.min(next, a.due);
    await this.wake(Math.max(Date.now() + 1000, next));
  }
  async fetch(req: Request) {
    try {
      return await this.handle(req);
    } catch (e) {
      if (e instanceof Problem) return json({ error: e.message }, 400);
      if (e instanceof z.ZodError || e instanceof SyntaxError)
        return json(
          { error: "Check the submitted fields and the GitHub link." },
          400,
        );
      return json(
        { error: "Could not complete this request. Please try again." },
        503,
      );
    }
  }
  private async handle(req: Request) {
    const { pathname: path, origin, hostname } = new URL(req.url);
    const get = req.method === "GET";
    if (get && path === base + "public")
      return json(this.listings.publicItems());
    // Only the outer Worker can call this object. It verifies Access before
    // forwarding a private path and replaces the internal reviewer header.
    const staff = path.startsWith(admin + "/")
      ? req.headers.get("x-explore-reviewer")
      : null;
    if (path.startsWith(admin + "/") && !staff) return denied();
    if (get && path === admin + "/queue")
      return json({
        submissions: this.listings.submissions(),
        published: this.listings.published(),
        notifications: !!this.env.EXPLORE_SLACK_WEBHOOK,
        delayed: Array.from(this.db.list({ prefix: "alert:" })).length,
      });
    if (
      get &&
      (path.startsWith(base + "images/") || path.startsWith(admin + "/images/"))
    ) {
      const id = path.split("/").pop()!;
      const visible = this.listings
        .publicItems()
        .some((item) => item.image === id);
      const image = (staff || visible) && this.db.get<string>("image:" + id);
      if (!image) return new Response(null, { status: 404 });
      return new Response(
        Uint8Array.from(atob(image), (c) => c.charCodeAt(0)),
        {
          headers: {
            "content-type": "image/webp",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'",
            "cache-control": "private, no-store",
          },
        },
      );
    }
    if (
      req.method !== "POST" ||
      (origin !== site && !["localhost", "127.0.0.1"].includes(hostname)) ||
      req.headers.get("Origin") !== origin ||
      req.headers.get("Content-Type") !== "application/json"
    )
      return denied();
    if (
      !req.headers.has("content-length") ||
      Number(req.headers.get("content-length")) > 520000
    )
      return json({ error: "Please use a smaller screenshot." }, 413);
    const data = z.record(z.string(), z.unknown()).parse(await req.json());
    const reader = githubReader(this.env.EXPLORE_GITHUB_TOKEN);
    if (path === admin + "/queue" && staff) {
      const s = source.parse(data);
      const { action, revision, note, reviewed } = decision.parse(data);
      if (action === "approve") {
        if (!reviewed)
          throw new Problem("Complete the security and quality review first.");
        const { item, review } = this.listings.pending(s, revision);
        const now = await inspect(
          s,
          reader,
          s.kind === "skills" ? item.version : undefined,
        );
        if (
          now.version !== item.version ||
          now.review.commit !== review.commit ||
          now.review.digest !== review.digest ||
          now.review.license !== review.license
        )
          throw new Problem(
            "The release or license changed. Request a fresh submission.",
          );
      }
      this.ctx.storage.transactionSync(() =>
        this.listings.change(staff, s, revision, action, note),
      );
      return json({ ok: true });
    }
    if (path === base + "status")
      return json(
        this.listings.status(await digest(secret.parse(data.receipt))),
      );
    if (path !== base + "listing") return denied();
    if (!submissionsEnabled(this.env))
      return json(
        {
          error:
            "Submissions are paused. You can still suggest an app on GitHub.",
        },
        503,
      );
    const op = z.enum(["submit", "preview"]).parse(data.action);
    const s = source.parse(data);
    const ip = await digest(req.headers.get("CF-Connecting-IP") || "dev");
    this.limit(ip, 20);
    if (op === "submit") this.limit("submit:" + ip, 5);
    await this.wake(Date.now() + 86400000);
    const meta = await inspect(s, reader);
    if (op === "preview") return json(meta);
    if (data.version !== meta.version)
      throw new Problem(
        "The source changed. Edit and preview the latest version.",
      );
    const values = fields.parse(data);
    if (
      values.compatible &&
      !this.listings
        .publicItems()
        .some((a) => a.kind === "apps" && a.repo === values.compatible)
    )
      throw new Problem("Choose a listed app.");
    const contact = z
      .string()
      .trim()
      .max(254)
      .email()
      .optional()
      .parse(data.contact);
    const bytes = data.image
      ? imageData.parse(data.image).split(",")[1]
      : undefined;
    const image = bytes ? crypto.randomUUID() : undefined;
    const prior = data.receipt
      ? await digest(secret.parse(data.receipt))
      : undefined;
    const token = prior
      ? secret.parse(data.receipt)
      : crypto.randomUUID().replaceAll("-", "") +
        crypto.randomUUID().replaceAll("-", "");
    const receipt = await digest(token);
    const revision = crypto.randomUUID();
    this.ctx.storage.transactionSync(() => {
      this.listings.submit(
        receipt,
        {
          item: {
            ...s,
            ...values,
            published: 0,
            version: meta.version,
            skillName: s.kind === "skills" ? meta.name : undefined,
            image,
          },
          status: "pending",
          note: "",
          contact,
          revision,
          submitted: Date.now(),
          review: meta.review,
        },
        prior,
      );
      if (bytes && image) this.db.put("image:" + image, bytes);
      schedule(this.ctx.storage, revision, s.kind);
    });
    // Persist first. A failed Slack request must never discard a submission.
    if (this.env.EXPLORE_SLACK_WEBHOOK) {
      await this.wake(Date.now() + 30000);
      this.ctx.waitUntil(
        deliver(this.ctx.storage, this.env.EXPLORE_SLACK_WEBHOOK),
      );
    }
    return json({ receipt: token });
  }
}
// Keep the build-time docs sitemap and add only the currently public catalog.
// Listing URLs consist solely of validated GitHub identifiers and slashes.
async function sitemap(req: Request, env: Env) {
  const asset = await env.ASSETS.fetch(new URL("/sitemap.xml", req.url));
  if (!asset.ok) return asset;
  const result = await env.EXPLORE.getByName("catalog")
    .fetch(site + base + "public")
    .catch(() => null);
  if (!result?.ok) return asset;
  const items = await result.json<Listing[]>();
  const links = items
    .map((item) => "<url><loc>" + site + url(item) + "</loc></url>")
    .join("\n");
  return new Response(
    (await asset.text()).replace("</urlset>", links + "\n</urlset>"),
    {
      headers: {
        "content-type": "application/xml; charset=utf-8",
        "cache-control": "public, max-age=60",
      },
    },
  );
}
export default {
  async fetch(req: Request, env: Settings) {
    const { pathname: path, origin } = new URL(req.url);
    if (path === "/pricing" || path === "/pricing/")
      return Response.redirect(
        new URL("/docs/how-it-works#what-it-costs", origin),
        301,
      );
    if (path === "/sitemap.xml" && req.method === "GET")
      return sitemap(req, env);
    if (path === admin || path.startsWith(admin + "/")) {
      const id = origin === site && (await reviewer(req, env));
      if (!id) return denied();
      if (path === admin || path === admin + "/") {
        const response = await server.fetch(req);
        const page = new Response(response.body, response);
        page.headers.set("cache-control", "private, no-store");
        page.headers.set("x-frame-options", "DENY");
        return page;
      }
      const verified = new Request(req);
      verified.headers.set("x-explore-reviewer", id);
      return env.EXPLORE.getByName("catalog").fetch(verified);
    }
    if (path.startsWith(base))
      return env.EXPLORE.getByName("catalog").fetch(req);
    return server.fetch(req);
  },
};
