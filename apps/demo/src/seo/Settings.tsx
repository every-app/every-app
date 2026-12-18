import { Page } from "@/client/components/PageHeader";
import { Btn } from "@/client/components/optic";
import { Row, Section } from "@/client/components/optic/workspace";
import { setPreferences, useDemo } from "../store";
import { go, type Route } from "../nav";
import { currencies } from "../data/preferences";
import { Pick } from "../ui/shared";
import { Tabs } from "../ui/Tabs";
import {
  ArchiveRow,
  GoogleLink,
  SettingSwitch,
  SiteDetails,
  ThemeRow,
} from "../settings/AppSettings";

const tabs = [
  { path: "seo/settings", label: "General" },
  { path: "seo/settings/integrations", label: "Integrations" },
];
function Account() {
  const s = useDemo(),
    p = s.preferences.seo;
  return (
    <Page title="Settings">
      <Section title="Appearance">
        <ThemeRow />
        <Row label="Distances">
          <Pick
            label="Distance unit"
            value={p.distance}
            items={["Miles", "Kilometers"]}
            onChange={(distance) => setPreferences("seo", { distance })}
          />
        </Row>
        <Row
          label="Currency"
          description="Estimated costs per click use fixed demo rates."
        >
          <Pick
            label="Currency"
            value={p.currency}
            items={currencies}
            onChange={(currency) => setPreferences("seo", { currency })}
          />
        </Row>
      </Section>
      <Section title="Every App">
        <Row
          label="Account and team"
          description="Your account, teammates and AI connections are managed on Every App."
        >
          <Btn onClick={() => go("connections/accounts")}>Open Every App</Btn>
        </Row>
      </Section>
      <Section title="About">
        <Row label="Version">Demo</Row>
      </Section>
    </Page>
  );
}
function Integrations() {
  const p = useDemo().preferences.seo;
  return (
    <>
      <div className="o-ws-pair">
        <Section title="Google Search Console">
          <GoogleLink id="search" label="Search Console" />
        </Section>
        <Section title="Google Analytics 4">
          <GoogleLink id="ga4" label="Google Analytics 4" />
        </Section>
      </div>
      <Section
        title="Embed links"
        description="Preview a project link in this browser. No dashboard is shared."
      >
        <SettingSwitch
          label="Show this project in another dashboard"
          checked={p.embed}
          onChange={(embed) => setPreferences("seo", { embed })}
        />
        {p.embed && (
          <Row label="Link" description="/embed/finch-and-fern/dashboard">
            <Btn onClick={() => go("seo/dashboard")}>View dashboard</Btn>
          </Row>
        )}
      </Section>
      <Section
        title="IndexNow"
        description="Let search engines know when a page changes. This simulation submits no URLs."
      >
        <SettingSwitch
          label="Set up IndexNow"
          checked={p.indexNow}
          onChange={(indexNow) => setPreferences("seo", { indexNow })}
        />
        {p.indexNow && <Row label="Demo website">Verified</Row>}
      </Section>
      <Section
        title="Shopify"
        description="Simulate permission to crawl a storefront."
      >
        <SettingSwitch
          label="Shopify crawler access"
          checked={p.crawlers}
          onChange={(crawlers) => setPreferences("seo", { crawlers })}
        />
      </Section>
    </>
  );
}
export function SEOSettings({ route }: { route: Route }) {
  const s = useDemo(),
    p = s.preferences.seo;
  if (route.page === "settings" && route.id === "account") return <Account />;
  if (p.archived)
    return (
      <Page title="Project settings">
        <Section title="Archived project">
          <Row
            label={s.siteName}
            description="Your keywords, briefs and reports are saved."
          >
            <Btn
              onClick={() => {
                setPreferences("seo", { archived: false });
                go("seo/dashboard");
              }}
            >
              Restore project
            </Btn>
          </Row>
        </Section>
      </Page>
    );
  const integrations = route.id === "integrations";
  return (
    <Page
      key={route.path}
      title="Project settings"
      description={s.siteName}
      nav={
        <Tabs
          label="Project settings sections"
          active={integrations ? tabs[1].path : tabs[0].path}
          tabs={tabs}
        />
      }
    >
      {integrations ? (
        <Integrations />
      ) : (
        <>
          <SiteDetails project>
            <Row
              label="Market"
              description="Choose a country for keyword and domain research. The sample rankings stay the same."
            >
              <Pick
                label="Market"
                value={p.market}
                items={[
                  "United States",
                  "Canada",
                  "United Kingdom",
                  "Australia",
                ]}
                onChange={(market) => setPreferences("seo", { market })}
              />
            </Row>
          </SiteDetails>
          <Section title="Connections">
            <Row
              label="OpenAnalytics"
              description="See where people come from and what they do on the site."
            >
              <Btn onClick={() => go("analytics/overview")}>Open analytics</Btn>
            </Row>
            <Row
              label="Google Search Console"
              description="Explore the searches bringing visitors to this project."
            >
              <Btn onClick={() => go("seo/insights")}>View insights</Btn>
            </Row>
          </Section>
          <Section title="Archive">
            <ArchiveRow
              label="Archive this project"
              description="Hide this project until you restore it. Your analytics site stays available."
              confirmLabel="Archive"
              onConfirm={() => setPreferences("seo", { archived: true })}
            />
          </Section>
        </>
      )}
    </Page>
  );
}
