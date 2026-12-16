import { createFileRoute, Link } from "@tanstack/react-router";
import { ReadingPage, Section } from "@/components/reading";
import { buildPageSeo } from "@/lib/seo";

export const Route = createFileRoute("/pricing")({
  component: Pricing,
  head: () =>
    buildPageSeo({
      title: "Pricing",
      titleSuffix: "EveryApp",
      path: "/pricing",
      description:
        "EveryApp is free and open source. You pay Cloudflare, from $5 a month, and the services you connect.",
    }),
});

// The same rows as "What it costs" on /docs/how-it-works. Change both together.
const COSTS: Array<[what: string, cost: string]> = [
  ["EveryApp", "Free and open source"],
  ["Cloudflare's Workers Paid plan", "$5 a month, then usage"],
  ["A .com domain", "About $10 a year"],
  ["A .dev or .app domain", "$1 for the first year"],
  [
    "An AI key, for apps that use AI",
    "Billed by use by OpenAI or OpenRouter, or Workers AI",
  ],
  ["A DataForSEO key, for OpenSEO", "Pay as you go, billed by DataForSEO"],
];

function Pricing() {
  return (
    <ReadingPage
      title="Pricing"
      intro="EveryApp is free and open source. It runs in your own Cloudflare account, so you pay Cloudflare and the services you connect."
    >
      <Section title="What it costs">
        <table>
          <thead>
            <tr>
              <th>What</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {COSTS.map(([what, cost]) => (
              <tr key={what}>
                <td>{what}</td>
                <td>{cost}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="What the $5 covers">
        <p>
          The $5 covers 10 million requests a month, far more than a few apps
          for a small team use. Past that, Cloudflare bills by use (
          <a
            href="https://developers.cloudflare.com/workers/platform/pricing/"
            target="_blank"
            rel="noopener noreferrer"
          >
            pricing
          </a>
          ).
        </p>
        <p>
          An app nobody uses costs $0. You pay for what you use, not per seat.
        </p>
      </Section>

      <Section title="Cap what your apps spend">
        <p>
          You can cap what your apps spend on AI and other keys, in dollars per
          month.{" "}
          <Link to="/docs/$" params={{ _splat: "usage" }}>
            Usage and caps
          </Link>
        </p>
      </Section>

      <Section title="More">
        <p>
          <Link to="/docs/$" params={{ _splat: "how-it-works" }}>
            How it works
          </Link>{" "}
          covers where your apps run and how they stay private.
        </p>
      </Section>
    </ReadingPage>
  );
}
