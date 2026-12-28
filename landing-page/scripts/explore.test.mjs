import { readFileSync, readdirSync } from "node:fs";
// Run after the production build. The worker and its SQLite storage run locally.
// All network traffic, including GitHub and Slack, stays in this test.
import { readBody } from "../src/explore/body.ts";
import { SignJWT } from "jose";
import { test } from "node:test";
import assert from "node:assert/strict";
import { testWorker } from "./test-worker.mjs";
const site = "https://everyapp.com";
const reviewKey =
  crypto.randomUUID().replaceAll("-", "") +
  crypto.randomUUID().replaceAll("-", "");
async function staff(
  mf,
  command,
  {
    key = reviewKey,
    audience = site + "/api/explore/reviews",
    expiry = "30s",
    issuer = "https://explore-reviews.everyapp.team",
  } = {},
) {
  const body = await new SignJWT({ command })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject("reviewer-1")
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expiry)
    .sign(new TextEncoder().encode(key));
  return mf.dispatchFetch(site + "/api/explore/reviews", {
    method: "POST",
    headers: { "content-type": "application/jwt" },
    body,
  });
}
const notifications = [];
let slackDown = false;
const version = "a".repeat(40);
const review = {
  license: "MIT",
  commit: version,
  signals: ["Package installation scripts"],
};
const unexpectedRequests = [];
async function remote(request) {
  const { hostname } = new URL(request.url);
  if (hostname === "hooks.slack.com") {
    notifications.push(await request.json());
    return slackDown
      ? new Response("Unavailable", { status: 503 })
      : new Response("ok");
  }
  unexpectedRequests.push(hostname);
  return new Response(null, { status: 429 });
}
function checkSiteLayout(html, path) {
  assert.ok(html.includes('aria-label="Main navigation"'), path);
  assert.ok(html.includes('class="theme-toggle"'), path);
  for (const [, label] of html.matchAll(
    /<(?:a|button) [^>]*aria-haspopup="dialog"[^>]*>(.*?)<\/(?:a|button)>/gs,
  )) {
    assert.match(label.replace(/<[^>]+>/g, "").trim(), /…$/, path);
    assert.doesNotMatch(label, /lucide-arrow-/, path);
  }
  assert.ok(html.includes('aria-label="Further reading"'), path);
  assert.doesNotMatch(html, /href="https?:\/\/oss\.new/);
}

test("Every prerendered page uses the site layout or the docs reader", () => {
  const files = readdirSync("dist/client", { recursive: true });
  for (const file of files.filter((file) => file.endsWith(".html"))) {
    const html = readFileSync("dist/client/" + file, "utf8");
    if (file.startsWith("docs/")) {
      assert.ok(html.includes('class="docs-brand"'), file);
    } else {
      checkSiteLayout(html, file);
    }
  }
});

function checkCard(html, path, alt) {
  for (const [attr, prefix] of [
    ["property", "og"],
    ["name", "twitter"],
  ]) {
    assert.ok(
      html.includes(
        `${attr}="${prefix}:image" content="${site}/og/${path}.png"`,
      ),
      path,
    );
    if (alt)
      assert.ok(
        html.includes(`${attr}="${prefix}:image:alt" content="${alt}"`),
        alt,
      );
  }
  const png = readFileSync(`dist/client/og/${path}.png`);
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
}

test("Sharing shows the homepage pitch or the visible article heading", () => {
  checkCard(
    readFileSync("dist/client/index.html", "utf8"),
    "home",
    "EveryApp. Every app your agents need. 100% open source on GitHub. everyapp.com.",
  );
  for (const file of ["home.png", "home-light.png"]) {
    assert.deepEqual(
      readFileSync(`dist/client/og/${file}`),
      readFileSync(`public/og/${file}`),
    );
  }
  for (const [path, heading] of [
    ["openhawk", "OpenHawk"],
    ["openscribe", "OpenScribe"],
    ["privacy", "Privacy policy"],
    ["docs/apps/openseo", "OpenSEO"],
    ["docs/agent/build", "Build an app"],
    [
      "blogs/composio",
      "Composio in EveryApp: Connect all your accounts in one place",
    ],
  ]) {
    checkCard(
      readFileSync(`dist/client/${path}/index.html`, "utf8"),
      path,
      heading,
    );
  }
});

test("The homepage links to EveryApp’s source and credits OpenSEO’s stars separately", () => {
  const html = readFileSync("dist/client/index.html", "utf8");
  const heading = html.match(/<h1>(.*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "");
  assert.equal(heading, "Every app your agents need");
  const source = html.match(
    /<a [^>]*href="https:\/\/github\.com\/every-app\/every-app"[^>]*>[\s\S]*?<\/a>/,
  )?.[0];
  assert.ok(source?.includes('aria-label="EveryApp on GitHub"'));
  assert.ok(html.includes("EveryApp is 100% open source"));
  assert.doesNotMatch(html, /try any app with sample data/i);
  const { openSeo } = JSON.parse(
    readFileSync("src/lib/openscribe-data.generated.json", "utf8"),
  ).repos;
  const intro = html.slice(html.indexOf("<h1>"), html.indexOf('id="apps"'));
  const badge = intro.match(
    /<a [^>]*href="https:\/\/github\.com\/every-app\/open-seo"[^>]*>[\s\S]*?<\/a>/,
  )?.[0];
  assert.ok(badge, "Missing link to OpenSEO on GitHub");
  assert.ok(Number.isSafeInteger(openSeo.stars) && openSeo.stars >= 0);
  assert.ok(badge.includes(`${openSeo.stars.toLocaleString("en-US")} stars`));
  const visible = badge.replace(/<[^>]+>/g, "").trim();
  assert.equal(visible, openSeo.label);
  assert.ok(badge.includes(`aria-label="${visible} GitHub stars for OpenSEO"`));
  assert.match(intro, /From the team behind[\s\S]+?alt="OpenSEO"/);
});

function checkGatewaySetup(html) {
  assert.match(
    html,
    /<a [^>]*class="solid gateway-link"[^>]*href="\/docs\/quickstart"[^>]*>Set up your Gateway…/,
  );
}

test("The homepage leads with the demo and keeps setup, building and sharing within reach", () => {
  const html = readFileSync("dist/client/index.html", "utf8");
  const intro = html.slice(html.indexOf("<h1>"), html.indexOf('id="apps"'));
  assert.match(
    intro,
    /<a class="solid" href="https:\/\/demo\.everyapp\.com\/">Try the demo/,
  );
  assert.match(
    intro,
    /class="outline-button"[^>]*href="\/docs\/quickstart"[^>]*>Set up EveryApp…/,
  );
  assert.ok(intro.indexOf("Try the demo") < intro.indexOf("Set up EveryApp"));
  assert.match(html, /class="solid gateway-link"[^>]*>Set up EveryApp…/);
  assert.match(intro, /class="intro-landscape" aria-hidden="true"/);
  assert.doesNotMatch(intro, /View meeting notes|No sign-in/);
  assert.doesNotMatch(html, /href="\/pricing"/);
  assert.equal(
    intro.match(/<p class="intro-lead">(.*?)<\/p>/)?.[1],
    "Run open source apps in your private cloud or build your own. Connect your agent once to use them all.",
  );
  const directory = html.slice(
    html.indexOf('id="apps"'),
    html.indexOf('id="build"'),
  );
  const heading = directory.slice(
    0,
    directory.indexOf('class="directory-grid"'),
  );
  assert.match(heading, /href="\/explore"[^>]*>View all/);
  assert.doesNotMatch(directory, /href="\/explore\/submit"/);
  const afterExamples = html.slice(
    html.indexOf('id="alternative"'),
    html.indexOf('id="technical-title"'),
  );
  assert.match(
    afterExamples,
    /href="\/explore\/submit"[^>]*>Share it with the community/,
  );

  const nav = html.match(
    /<nav [^>]*aria-label="Main navigation"[^>]*>[\s\S]*?<\/nav>/,
  )?.[0];
  assert.ok(nav?.includes('<a href="/explore">Apps</a>'));
  assert.ok(nav?.includes('<a href="/docs/create-an-app">Build your own</a>'));
  assert.ok(nav?.includes('<a href="/docs/how-it-works">How it works</a>'));
  assert.match(html, /<h2 [^>]*>For our fellow nerds<\/h2>/);
  assert.ok(html.includes('href="/docs/how-it-works"'));
  const diagram = html.match(/class="gateway-network".*?<\/button>/s)?.[0];
  assert.ok(diagram);
  assert.match(diagram, /role="img" aria-label="The Gateway checks/);
  assert.match(diagram, /Your team.*AI agent.*via MCP.*Checks access/s);
  assert.match(
    diagram,
    /Private apps.*OpenSEO.*OpenCRM.*OpenHawk.*External tools/s,
  );
  assert.match(html, /aria-label="Play Gateway animation"/);
  assert.doesNotMatch(html, /gateway-demo[.-]/);
});

test("The homepage offers both build prompts without illustrated demos", () => {
  const html = readFileSync("dist/client/index.html", "utf8");
  for (const [id, headline, description, action] of [
    [
      "build",
      "Build powerful tools unique to you",
      "the operating system for your business",
      "See the mission control prompt…",
    ],
    [
      "alternative",
      "Replace a subscription",
      "Use AI to create an alternative",
      "See the replacement prompt…",
    ],
  ]) {
    const section = html.match(
      new RegExp(`<section id="${id}"[^>]*>([\\s\\S]*?)</section>`),
    )?.[1];
    assert.ok(section?.includes(headline));
    assert.ok(section.includes(description));
    assert.ok(section.includes(action));
    assert.ok(section.includes('aria-haspopup="dialog"'));
    assert.doesNotMatch(section, /<button|<img|<svg|<ul/);
    assert.ok(section.includes('href="/docs/create-an-app"'));
  }
});

const settings = {
  EXPLORE_REVIEW_KEY: reviewKey,
  EXPLORE_SUBMISSIONS: "open",
  EXPLORE_SLACK_WEBHOOK: "https://hooks.slack.com/services/test/local/only",
};

function directoryWorker(t, bindings) {
  return testWorker(t, bindings, remote);
}

test("Old pricing links go to the cost breakdown in the docs", async (t) => {
  const mf = directoryWorker(t, {});
  for (const path of ["/pricing", "/pricing/"]) {
    const res = await mf.dispatchFetch(site + path, { redirect: "manual" });
    assert.equal(res.status, 301);
    assert.equal(
      res.headers.get("location"),
      site + "/docs/how-it-works#what-it-costs",
    );
  }
});

test("Sharing falls back to GitHub until staff review is configured and sharing is enabled", async (t) => {
  for (const bindings of [
    {},
    { ...settings, EXPLORE_REVIEW_KEY: "invalid" },
    { ...settings, EXPLORE_SUBMISSIONS: "" },
    { ...settings, EXPLORE_SLACK_WEBHOOK: "https://example.org/invalid" },
  ]) {
    const mf = directoryWorker(t, bindings);
    const get = (path) => mf.dispatchFetch(site + path);
    const html = await (await get("/explore/submit")).text();
    checkCard(html, "explore/submit", "Submit your app to the directory");
    assert.match(html, /awesome-every-app#share-your-app/);
    assert.doesNotMatch(html, /Import from GitHub/);
    assert.match(await (await get("/explore")).text(), /OpenCRM/);
    assert.doesNotMatch(
      await (await get("/explore/skills")).text(),
      /Share a skill/,
    );
    for (const action of ["preview", "submit"]) {
      const response = await mf.dispatchFetch(site + "/api/explore/listing", {
        method: "POST",
        headers: { "content-type": "application/json", origin: site },
        body: JSON.stringify({ action, kind: "apps", repo: "people/tasks" }),
      });
      assert.equal(response.status, 503);
      assert.match((await response.json()).error, /paused/);
    }
  }
});

test("Explore bounds both declared and streamed bytes before parsing", async () => {
  const read = (length) => {
    const body = new ReadableStream({
      start(controller) {
        for (const text of ["a", "é"])
          controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
    return readBody(
      { headers: new Headers({ "content-length": length }), body },
      3,
    );
  };
  for (const length of ["invalid", "-1", "3.0", "3e0", "0", "4", "2"])
    assert.equal(await read(length), null, length);
  assert.equal(await read("3"), "aé");
});

test("Staff can check the queue before launch and use it without Slack", async (t) => {
  const mf = directoryWorker(t, { EXPLORE_REVIEW_KEY: reviewKey });
  const response = await staff(mf, { action: "queue" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const paused = await response.json();
  assert.equal(paused.accepting, false);
  assert.deepEqual(paused.submissions, []);
  assert.deepEqual(
    paused.published.map((row) => row.item),
    await (await mf.dispatchFetch(site + "/api/explore/public")).json(),
  );
  const open = directoryWorker(t, {
    EXPLORE_REVIEW_KEY: reviewKey,
    EXPLORE_SUBMISSIONS: "open",
  });
  const result = await open.dispatchFetch(site + "/api/explore/listing", {
    method: "POST",
    headers: { "content-type": "application/json", origin: site },
    body: JSON.stringify({
      action: "submit",
      repo: "people/tasks",
      kind: "apps",
      description: "A project tracker.",
    }),
  });
  assert.equal(result.status, 200);
  const q = await (await staff(open, { action: "queue" })).json();
  assert.equal(q.notifications, false);
  assert.equal(q.delayed, 0);
  assert.equal(q.submissions.length, 1);
  assert.equal(q.submissions[0].item.name, "tasks");
  assert.equal(q.submissions[0].item.version, "");
  assert.equal(q.submissions[0].review, undefined);
  assert.deepEqual(unexpectedRequests, []);
  for (const suffix of ["", "?type=skills"]) {
    const html = await (
      await open.dispatchFetch(site + "/explore/submit" + suffix)
    ).text();
    assert.match(html, /Submit for review/);
    assert.doesNotMatch(html, /Import from GitHub|Preview listing/);
  }
});

test("Explore public directory and private publishing", async (t) => {
  const mf = directoryWorker(t, settings);
  const get = (path) =>
    mf.dispatchFetch(site + path, {
      redirect: "manual",
    });
  for (const [path, needle, card] of [
    ["/explore", "OpenCRM", "apps"],
    ["/explore/community", "Community", "community"],
    ["/explore/skills", "Keyword gap", "skills"],
    [
      "/explore/skills/every-app/seo-party-skills/skills/keyword-gap",
      "gh skill install",
      "skills/every-app/seo-party-skills/skills/keyword-gap",
    ],
    [
      "/explore/apps/every-app/open-seo",
      "Install in my workspace",
      "apps/every-app/open-seo",
    ],
    ["/explore/submit", "Share an app", "submit"],
    ["/explore/submit?type=skills", "Share a skill", "submit-skill"],
    ["/explore/status", "Submission status", "status"],
  ]) {
    const res = await get(path);
    const text = await res.text();
    assert.equal(res.status, 200, path + " " + text.slice(0, 120));
    assert.ok(text.includes(needle), path + " " + text.slice(0, 120));
    checkSiteLayout(text, path);
    checkCard(text, "explore/" + card);
  }
  const platform = "/explore/skills/every-app/every-app/skills/";
  const moved = await get(platform + "port-to-every-app");
  assert.equal(moved.status, 301);
  assert.equal(
    new URL(moved.headers.get("location"), site).pathname,
    platform + "every-app-mvp",
  );
  const inbox = "/api/explore/reviews";
  const post = (body, path = "/api/explore/listing", origin = site) =>
    mf.dispatchFetch(site + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "x-explore-reviewer": "ignored",
      },
      body: JSON.stringify(body),
    });
  const queue = async () => (await staff(mf, { action: "queue" })).json();
  const catalog = async () => (await get("/api/explore/public")).json();
  const status = async (receipt) =>
    (await post({ receipt }, "/api/explore/status")).json();
  const decide = (row, action, note = "", reviewed = true) =>
    staff(mf, {
      repo: row.item.repo,
      kind: row.item.kind,
      folder: row.item.folder,
      revision: row.revision,
      action,
      reviewed: reviewed || undefined,
      checked:
        action === "approve"
          ? row.item.kind === "skills"
            ? { version, skillName: "organize", review }
            : { version: "v1", review }
          : undefined,
      note,
    });
  const accepted = async (response) => {
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    return data;
  };
  const original = await catalog();
  await t.test(
    "The homepage shows EveryApp’s apps and a build option without directory controls",
    async () => {
      const html = readFileSync("dist/client/index.html", "utf8");
      const apps = original.filter((item) => item.kind === "apps");
      const cards = [
        ...html.matchAll(
          /<a [^>]*href="(\/explore\/apps\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
        ),
      ];
      assert.deepEqual(
        cards.map(([, href]) => href),
        ["open-seo", "open-crm", "openhawk", "open-scribe", "open-mail"].map(
          (app) => "/explore/apps/every-app/" + app,
        ),
      );
      assert.doesNotMatch(
        html,
        /href="\/explore\/community"|type="search"|aria-keyshortcuts="\/"/,
      );
      assert.match(html, /Apps by EveryApp/);
      assert.doesNotMatch(html, /Apps ready out of the box/);
      const build = html.match(
        /<a [^>]*class="[^"]*build-card[^"]*"[^>]*>[\s\S]*?<\/a>/,
      )?.[0];
      assert.ok(
        build?.includes('href="#build"') && build.includes('data-art="build"'),
      );
      assert.doesNotMatch(html, /log-everyapp|data-art="log"/);
      const artwork = new Set();
      for (const [, href, content] of cards) {
        const item = apps.find((app) => href === "/explore/apps/" + app.repo);
        assert.ok(item, "Unlisted app on homepage: " + href);
        assert.ok(content.includes(item.name), "Missing app name for " + href);
        const res = await get(href);
        assert.equal(res.status, 200, href);
        const detail = await res.text();
        assert.ok(detail.includes(item.name), href);
        checkGatewaySetup(detail);
        // The Gateway's browser installer refuses OpenHawk.
        const terminal = item.repo === "every-app/openhawk";
        assert.equal(
          detail.includes("Install in my workspace"),
          !terminal,
          href,
        );
        if (terminal) {
          assert.ok(detail.includes("everyapp install https://"), href);
          assert.ok(detail.includes('href="/openhawk#set-up"'), href);
          assert.ok(detail.includes("everyapp 0.5.2 or newer"), href);
        }
        assert.ok(detail.includes("See an example…"), href);
        const art = content.match(/data-art="[^"]+"/)?.[0];
        if (art) {
          assert.ok(detail.includes(art), "Mismatched illustration on " + href);
          artwork.add(art);
        }
      }
      assert.equal(
        artwork.size,
        cards.length,
        "Each featured app has its own illustration",
      );
    },
  );
  await t.test(
    "OpenAnalytics keeps its listing, artwork and example off the homepage",
    async () => {
      const path = "/explore/apps/every-app/open-analytics";
      assert.ok((await (await get("/explore")).text()).includes(path));
      const detail = await (await get(path)).text();
      assert.ok(detail.includes('data-art="analytics"'));
      assert.ok(detail.includes("See an example…"));
      assert.ok(detail.includes("Install in my workspace"));
    },
  );
  await t.test("Explore tabs keep the same heading and subtitle", async () => {
    for (const path of ["/explore", "/explore/community", "/explore/skills"]) {
      const page = await get(path);
      assert.equal(page.status, 200, path);
      const html = await page.text();
      assert.match(html, /<h1>Explore apps<\/h1>/, path);
      assert.match(
        html,
        /<p class="market-lead">Find apps and skills from EveryApp and the community\.<\/p>/,
        path,
      );
    }
  });
  async function communityLinks() {
    const page = await get("/explore/community");
    assert.equal(page.status, 200);
    const html = await page.text();
    return [...html.matchAll(/href="\/explore\/apps\/([^"]+)"/g)].map(
      (match) => match[1],
    );
  }
  const community = original
    .filter(
      (item) => item.kind === "apps" && !item.repo.startsWith("every-app/"),
    )
    .map((item) => item.repo);
  assert.ok(community.includes("matthewdonsemail-lab/log-everyapp"));
  assert.deepEqual(await communityLinks(), community);
  assert.equal((await get("/explore/admin")).status, 404);
  assert.equal((await get(inbox)).status, 403);
  assert.equal((await post({ action: "queue" }, inbox)).status, 403);
  for (const bad of [
    { key: "f".repeat(64) },
    { audience: "other" },
    { issuer: "other" },
    { expiry: "-2m" },
  ]) {
    assert.equal((await staff(mf, { action: "queue" }, bad)).status, 403);
  }
  assert.ok(
    !(await (await get("/explore/status")).text()).includes(
      "analytics.everyapp.team/script.js",
    ),
  );
  const app = { repo: "people/tasks", kind: "apps", folder: "" };
  assert.equal((await post({ ...app, action: "preview" })).status, 400);
  const data = {
    ...app,
    name: "Tasks",
    category: "Projects",
    needs: "None",
    action: "submit",
    version: "forged",
    review,
    skillName: "forged",
    description: "A private test description.",
    contact: "maker@example.test",
    image:
      "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  };
  assert.equal(
    (await post(data, undefined, "https://example.org")).status,
    403,
  );
  const { receipt } = await accepted(await post(data));
  assert.equal((await status(receipt)).status, "pending");
  assert.equal(
    (await post({ receipt: "0".repeat(64) }, "/api/explore/status")).status,
    400,
  );
  assert.deepEqual(await catalog(), original);
  assert.equal((await get("/explore/apps/people/tasks")).status, 404);
  assert.deepEqual(await communityLinks(), community);
  const pending = (await queue()).submissions[0];
  assert.equal(pending.contact, data.contact);
  assert.equal(pending.review, undefined);
  assert.equal(pending.item.version, "");
  assert.equal(pending.item.skillName, undefined);
  assert.equal(pending.receipt, undefined);
  assert.equal((await post(data)).status, 400);
  const image = "/images/" + pending.item.image;
  assert.equal((await get("/api/explore" + image)).status, 404);
  assert.equal((await get("/explore/admin" + image)).status, 404);
  assert.equal(
    (await staff(mf, { action: "image", id: pending.item.image })).status,
    200,
  );
  for (let n = 0; n < 40 && !notifications.length; n++)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].text, /explore-reviews\.everyapp\.team\/#/);
  for (const value of [receipt, data.contact, data.description, data.repo])
    assert.ok(!JSON.stringify(notifications).includes(value));
  assert.equal((await decide(pending, "approve", "", false)).status, 400);
  for (const checked of [
    undefined,
    { version: "v1; echo", review },
    { version: "v1", review: { ...review, commit: "bad" } },
  ]) {
    assert.equal(
      (
        await staff(mf, {
          ...app,
          revision: pending.revision,
          action: "approve",
          reviewed: true,
          checked,
        })
      ).status,
      400,
    );
  }
  assert.deepEqual(await catalog(), original);
  await accepted(await decide(pending, "approve"));
  assert.deepEqual((await queue()).submissions[0].review, review);
  assert.equal((await queue()).submissions[0].reviewedBy, "reviewer-1");
  assert.equal((await decide(pending, "reject", "late")).status, 400);
  assert.equal((await status(receipt)).status, "listed");
  const live = await catalog();
  assert.equal(live.length, original.length + 1);
  assert.deepEqual(await communityLinks(), [...community, app.repo]);
  assert.ok(!JSON.stringify(live).includes(data.contact));
  assert.equal((await get("/api/explore" + image)).status, 200);
  const listing = await (await get("/explore/apps/people/tasks")).text();
  assert.match(listing, /people\/tasks\/releases\/tag\/v1/);
  checkCard(listing, "explore/community");
  const update = {
    ...data,
    image: undefined,
    description: "An update awaiting review.",
  };
  slackDown = true;
  const revised = await accepted(await post(update));
  assert.equal((await queue()).delayed, 1);
  assert.equal((await status(revised.receipt)).status, "pending");
  slackDown = false;
  const next = (await queue()).submissions.find((r) => r.status === "pending");
  assert.equal((await decide(next, "changes")).status, 400);
  await accepted(await decide(next, "changes", "Explain setup"));
  assert.equal((await status(revised.receipt)).note, "Explain setup");
  assert.deepEqual(await catalog(), live);
  await accepted(
    await post({ ...update, receipt: revised.receipt, needs: "A browser" }),
  );
  assert.equal((await status(revised.receipt)).status, "pending");
  assert.equal((await decide(next, "approve")).status, 400);
  const submitted = (await queue()).submissions.find(
    (r) => r.status === "pending",
  );
  await accepted(await decide(submitted, "reject", "Missing instructions"));
  assert.equal((await status(revised.receipt)).status, "rejected");
  assert.deepEqual(await catalog(), live);
  const published = (await queue()).published;
  await accepted(
    await decide(
      published.find((r) => r.item.repo === app.repo),
      "unlist",
    ),
  );
  assert.deepEqual(await catalog(), original);
  assert.deepEqual(await communityLinks(), community);
  assert.equal((await get("/api/explore" + image)).status, 404);
  await accepted(
    await decide(
      published.find((r) => r.revision === "seed"),
      "unlist",
    ),
  );
  assert.equal((await catalog()).length, original.length - 1);
  for (const [folder, target] of [
    ["", "organize"],
    ["skills/plan", "skills/plan/SKILL.md"],
    ["skills/write", "skills/write/SKILL.md"],
  ]) {
    const skill = { ...update, kind: "skills", version, folder };
    const made = await mf.dispatchFetch(site + "/api/explore/listing", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: site,
        "cf-connecting-ip": "192.0.2.91",
      },
      body: JSON.stringify(skill),
    });
    await accepted(made);
    const row = (await queue()).submissions.find((r) => r.status === "pending");
    assert.equal(
      (
        await staff(mf, {
          ...app,
          kind: "skills",
          folder,
          revision: row.revision,
          action: "approve",
          reviewed: true,
          checked: { version, skillName: "unsafe name", review },
        })
      ).status,
      400,
    );
    await accepted(await decide(row, "approve"));
    const html = await (
      await get("/explore/skills/people/tasks" + (folder ? "/" + folder : ""))
    ).text();
    checkCard(html, "explore/skills");
    assert.ok(
      html.includes(
        "gh skill install people/tasks " + target + " --pin " + version,
      ),
    );
  }
  assert.deepEqual(unexpectedRequests, []);
});
