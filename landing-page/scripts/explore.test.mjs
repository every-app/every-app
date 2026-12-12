import { readFileSync, readdirSync } from "node:fs";
import { listings } from "../src/explore/catalog.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = require(
  require.resolve("miniflare", { paths: [require.resolve("wrangler")] }),
);
const site = "https://everyapp.com";
function checkSiteLayout(html, path) {
  assert.ok(html.includes('aria-label="Main navigation"'), path);
  assert.ok(html.includes('class="theme-toggle"'), path);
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

test("The homepage links to EveryApp’s source and credits OpenSEO’s stars separately", () => {
  const html = readFileSync("dist/client/index.html", "utf8");
  const heading = html.match(/<h1>(.*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "");
  assert.equal(heading, "Every app your business needs");
  const source = html.match(
    /<a [^>]*href="https:\/\/github\.com\/every-app\/every-app"[^>]*>[\s\S]*?<\/a>/,
  )?.[0];
  assert.ok(source?.includes("EveryApp is 100% open source"));
  assert.doesNotMatch(html, /try any app with sample data/i);
  const { openSeo } = JSON.parse(
    readFileSync("src/lib/openscribe-data.generated.json", "utf8"),
  ).repos;
  const badge = html.match(
    /<a [^>]*href="https:\/\/github\.com\/every-app\/open-seo"[^>]*>[\s\S]*?<\/a>/,
  )?.[0];
  assert.ok(badge, "Missing link to OpenSEO on GitHub");
  assert.ok(Number.isSafeInteger(openSeo.stars) && openSeo.stars >= 0);
  assert.ok(badge.includes(`${openSeo.stars.toLocaleString("en-US")} stars`));
  const visible = badge.replace(/<[^>]+>/g, "").trim();
  assert.equal(visible, openSeo.label);
  assert.ok(badge.includes(`aria-label="${visible} GitHub stars for OpenSEO"`));
  assert.match(html, /From the makers of[\s\S]+?alt="OpenSEO"/);
});

function checkGatewaySetup(html) {
  assert.match(
    html,
    /<a [^>]*class="solid gateway-link"[^>]*href="\/docs\/quickstart"[^>]*>Set up your Gateway/,
  );
}

test("The homepage leads to Gateway setup, creating apps and sharing them", () => {
  const html = readFileSync("dist/client/index.html", "utf8");
  const intro = html.slice(html.indexOf("<h1>"), html.indexOf('id="apps"'));
  checkGatewaySetup(intro);
  assert.match(intro, /private workspace/);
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
    /href="https:\/\/github\.com\/every-app\/awesome-every-app#share-your-app"[^>]*>Share it with the community/,
  );

  const nav = html.match(
    /<nav [^>]*aria-label="Main navigation"[^>]*>[\s\S]*?<\/nav>/,
  )?.[0];
  assert.ok(nav?.includes('<a href="/docs/create-an-app">Create an app</a>'));
  assert.match(html, /<h2 [^>]*>For the nerds<\/h2>/);
  assert.ok(html.includes('href="/docs/how-it-works"'));
  assert.ok(html.includes('poster="/media/gateway-demo-poster.webp"'));
});

test("The homepage shows a custom dashboard and an open source alternative", () => {
  const html = readFileSync("dist/client/index.html", "utf8");
  for (const [id, headline, labels] of [
    [
      "build",
      "Build powerful tools unique to you",
      [
        "How much renewal revenue is at risk?",
        "Billing",
        "Usage",
        "Support",
        "Next question",
        "See the mission control prompt",
      ],
    ],
    [
      "alternative",
      "Replace a subscription",
      [
        "Form builder",
        "Applicant tracker",
        "Survey",
        "Learn from your customers",
        "See the replacement prompt",
      ],
    ],
  ]) {
    const section = html.match(
      new RegExp(`<section id="${id}"[^>]*>([\\s\\S]*?)</section>`),
    )?.[1];
    assert.ok(section?.includes(headline));
    if (id === "alternative") {
      assert.ok(section.includes("open source alternative"));
      assert.doesNotMatch(section, /<button|Typeform|Ashby/);
    }
    for (const label of labels) assert.ok(section.includes(label), label);
    assert.ok(section.includes('href="/docs/create-an-app"'));
  }
});

test("Explore the public directory", async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        "index.js",
        ...readdirSync("dist/server/assets")
          .filter((x) => x.endsWith(".js"))
          .map((x) => "assets/" + x),
      ].map((path) => ({ type: "ESModule", path: "dist/server/" + path })),
      compatibilityDate: "2026-02-19",
      compatibilityFlags: ["nodejs_compat"],
      outboundService: () => new Response("Offline", { status: 503 }),
    }),
  );
  t.after(() => mf.dispose());
  const get = (path) => mf.dispatchFetch(site + path, { redirect: "manual" });
  for (const [path, needle] of [
    ["/explore", "OpenCRM"],
    ["/explore/skills", "Keyword gap"],
    [
      "/explore/skills/every-app/seo-party-skills/skills/keyword-gap",
      "gh skill install",
    ],
    ["/explore/apps/every-app/open-seo", "Install in my workspace"],
  ]) {
    const res = await get(path);
    const text = await res.text();
    assert.equal(res.status, 200, path + " " + text.slice(0, 120));
    assert.ok(text.includes(needle), path + " " + text.slice(0, 120));
    checkSiteLayout(text, path);
  }
  await t.test(
    "The homepage shows EveryApp’s apps and a build option without directory controls",
    async () => {
      const html = readFileSync("dist/client/index.html", "utf8");
      const apps = listings.filter((item) => item.kind === "apps");
      const cards = [
        ...html.matchAll(
          /<a [^>]*href="(\/explore\/apps\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/g,
        ),
      ];
      assert.deepEqual(
        cards.map(([, href]) => href),
        ["seo", "crm", "scribe", "mail", "analytics"].map(
          (app) => "/explore/apps/every-app/open-" + app,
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
        assert.ok(detail.includes("Install in my workspace"), href);
        assert.ok(detail.includes("See an example"), href);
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
  const community = listings
    .filter(
      (item) => item.kind === "apps" && !item.repo.startsWith("every-app/"),
    )
    .map((item) => item.repo);
  assert.ok(community.includes("matthewdonsemail-lab/log-everyapp"));
  assert.deepEqual(await communityLinks(), community);
  for (const path of ["/explore/submit", "/explore/admin", "/explore/status"]) {
    assert.equal((await get(path)).status, 404, path);
  }
});
