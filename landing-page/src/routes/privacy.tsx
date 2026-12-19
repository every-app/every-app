import { createFileRoute } from "@tanstack/react-router";
import { ReadingPage, Section } from "@/components/reading";
import { buildPageSeo } from "@/lib/seo";

export const Route = createFileRoute("/privacy")({
  component: PrivacyPolicy,
  head: () =>
    buildPageSeo({
      title: "Privacy",
      cardTitle: "Privacy policy",
      titleSuffix: "EveryApp",
      path: "/privacy",
      description:
        "What everyapp.com collects: self-hosted site analytics and the email addresses people leave to hear about releases. And the short daily usage report a Gateway sends us.",
    }),
});

function PrivacyPolicy() {
  return (
    <ReadingPage title="Privacy" intro="Effective date: December 19, 2026">
      <Section title="Analytics">
        <p>
          This site loads its own analytics script from analytics.everyapp.team:
          our own OpenAnalytics, running behind our own Gateway at
          everyapp.team. It counts page views, clicks on links to the demo and
          GitHub, app previews, steps toward setup, copies of prompts and
          commands, and successful signups for updates. These events can include
          the public app name and which button you used. We don’t send your
          email address, workspace address or prompt text with them. We use no
          tracking cookies and share nothing with third-party trackers or ad
          networks.
        </p>
      </Section>

      <Section title="Hear about releases">
        <p>
          If you leave your email address in the "Keep me posted" form on the
          home page, it goes to our mailing list at Loops (loops.so) and we use
          it only to tell you about releases and breaking changes. Every email
          has an unsubscribe link, or email support@everyapp.dev to have it
          removed.
        </p>
      </Section>

      <Section title="Cookies">
        <p>
          The site sets no cookies for tracking. It remembers your light or dark
          theme choice in your browser's local storage.
        </p>
      </Section>

      <Section title="Your Gateway">
        <p>
          EveryApp itself runs in your own Cloudflare account. The data your
          Gateway and apps hold stays with you.
        </p>
      </Section>

      <Section title="Usage reports from Gateways">
        <p>
          Once a day, a self-hosted Gateway sends us a short usage report: a
          random ID, its version, the month it was set up, and rounded counts of
          members, apps, MCP servers and how much they are used. It holds no
          domain, name or email, and nothing inside an app. Apps you built and
          MCP servers you connected are never named.
        </p>
        <p>
          We don't store your domain or the time a report arrived, and no other
          company receives the reports. We keep them for 25 months. An owner or
          admin can read the exact report and turn reports off under Manage
          workspace, or with <code>everyapp telemetry off</code>.{" "}
          <a href="/docs/telemetry">What a report holds</a>.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          Questions about this policy go to{" "}
          <a href="mailto:support@everyapp.dev">support@everyapp.dev</a>.
        </p>
      </Section>
    </ReadingPage>
  );
}
