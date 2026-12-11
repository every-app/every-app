/**
 * The hand-written half of the provider pages (landing-page/content/docs/providers):
 * which company each entry belongs to, the category it is listed under, which
 * apps use it, and numbered steps for getting the credential where the
 * catalog's one-line hint isn't enough. Everything else on a page (ids,
 * settings, hosts, commands, scope spelling, costs, the docs URL) comes from the
 * catalog, the OAuth presets and the sign-in providers through
 * providerPages.ts, so a provider added there gets a page with generic steps
 * the next time `pnpm -C packages/cli docs:update` runs.
 *
 * Steps are short and plain: what to open, what to click, what to copy.
 * They summarize the agent docs' setup guides (landing-page/content/agent/setup)
 * where one exists; each page links that guide for the full version.
 */

export type ProviderCategory =
  | "ai"
  | "speech"
  | "search"
  | "email"
  | "payments"
  | "work"
  | "dev"
  | "social"
  | "signin";

/** The index's sections, in order. */
export const CATEGORIES: ReadonlyArray<{ id: ProviderCategory; title: string }> = [
  { id: "ai", title: "AI models" },
  { id: "speech", title: "Speech, images and embeddings" },
  { id: "search", title: "Search, scraping and data" },
  { id: "email", title: "Email and messaging" },
  { id: "payments", title: "Payments and commerce" },
  { id: "work", title: "CRM, docs and work tools" },
  { id: "dev", title: "Developer tools and infrastructure" },
  { id: "social", title: "Social and content" },
  { id: "signin", title: "Sign-in only" },
];

/**
 * An entry's company page, where it isn't the entry's id with `-oauth`
 * dropped: `github-oauth` lands on `github` by that rule, Google Workspace
 * here.
 */
export const COMPANY_OF: Readonly<Record<string, string>> = {
  "google-workspace": "google",
  "microsoft-365": "microsoft",
  "turso-db": "turso",
};

/** The category of a company whose tags don't say it plainly. */
export const CATEGORY_OF: Readonly<Record<string, ProviderCategory>> = {
  email: "email",
  google: "work",
  microsoft: "work",
  slack: "email",
  discord: "social",
  "workers-ai": "ai",
  "ai-gateway": "ai",
  openrouter: "ai",
  openai: "ai",
  dataforseo: "search",
  context: "search",
  treg: "search",
  github: "dev",
  gitlab: "dev",
  cloudflare: "dev",
  posthog: "dev",
  mixpanel: "dev",
  segment: "dev",
  daytona: "dev",
  linear: "work",
  notion: "work",
  atlassian: "work",
  zoom: "work",
  granola: "work",
  dropbox: "work",
  airtable: "work",
  hubspot: "work",
  attio: "work",
  pipedrive: "work",
  intercom: "email",
  crisp: "email",
  twilio: "email",
  postmark: "email",
  sendgrid: "email",
  spotify: "social",
  x: "social",
  mapbox: "search",
  openweather: "search",
  newsapi: "search",
  replicate: "speech",
  huggingface: "speech",
  voyage: "speech",
  deepgram: "speech",
  elevenlabs: "speech",
  assemblyai: "speech",
  apple: "signin",
  oidc: "signin",
};

/** A tag of an entry, to the category it suggests, for a company CATEGORY_OF doesn't name. */
export const CATEGORY_OF_TAG: Readonly<Record<string, ProviderCategory>> = {
  llm: "ai",
  speech: "speech",
  embeddings: "speech",
  images: "speech",
  search: "search",
  scrape: "search",
  serp: "search",
  email: "email",
  sms: "email",
  messaging: "email",
  payments: "payments",
  billing: "payments",
  ecommerce: "payments",
  finance: "payments",
  crm: "work",
  docs: "work",
  issues: "work",
  database: "dev",
  hosting: "dev",
  analytics: "dev",
  code: "dev",
};

export interface CompanyGuide {
  /** The page's title, when the entries' labels aren't it. */
  name?: string;
  /** One or two sentences under the title, when the entries' descriptions aren't enough. */
  blurb?: string;
  /** The apps that use it, as Markdown: "[OpenSEO](/docs/apps/openseo) for keyword data". */
  usedBy?: readonly string[];
  /** Steps to get an API key (or an AI provider's key). */
  key?: readonly string[];
  /** Why the example needs a write grant even to read data. */
  writeForReads?: string;
  /** Steps to make the OAuth client for "Connect accounts". */
  connect?: readonly string[];
  /** Extra sections, `## Title` then Markdown, after the generated ones. */
  extra?: ReadonlyArray<{ title: string; body: string }>;
}

const OPENSEO = "[OpenSEO](/docs/apps/openseo)";
const CRM = "[OpenCRM](/docs/apps/crm)";
const INBOX = "[OpenMail](/docs/apps/openmail)";
const ANALYTICS = "[OpenAnalytics](/docs/apps/analytics)";

/**
 * The scopes an OAuth provider's "Use it in an app" example lists, by
 * provider id: the provider's own scope strings, as an app writes them in
 * `everyapp.config.ts`. One a provider page shows when it has no entry
 * here is a placeholder naming the provider's list.
 */
export const EXAMPLE_SCOPES: Readonly<Record<string, readonly string[]>> = {
  "google-workspace": ["gmail.readonly", "calendar.readonly"],
  "microsoft-365": ["Mail.Read"],
  slack: ["chat:write"],
  "github-oauth": ["repo"],
  "notion-oauth": [],
  "linear-oauth": ["read"],
  "gitlab-oauth": ["read_api"],
  atlassian: ["read:jira-work"],
  "hubspot-oauth": ["crm.objects.contacts.read"],
  zoom: ["meeting:read:list_meetings"],
  dropbox: ["files.metadata.read"],
  spotify: ["playlist-read-private"],
  "x-oauth": ["tweet.write"],
};

/** Hand-written guides, by company page. A company without one gets generic steps. */
export const GUIDES: Readonly<Record<string, CompanyGuide>> = {
  openrouter: {
    blurb:
      "One key for hundreds of models from every major lab. Set it first: most apps run on it.",
    usedBy: [`${OPENSEO} for its SEO agent`, `${CRM} for its research agent and web research`, `${INBOX} for its email agent`],
    key: [
      "Sign in or sign up at [openrouter.ai](https://openrouter.ai/sign-in), with Google, GitHub or an email address.",
      "Add credits at [Settings → Credits](https://openrouter.ai/settings/credits): $10 is a good start, $5 the minimum. Without credits every call fails.",
      "Open [Settings → Keys](https://openrouter.ai/settings/keys) and select **Create Key**. Give it a monthly credit limit you're happy to lose.",
      "Copy the key. It's shown once.",
    ],
  },
  openai: {
    key: [
      "Sign in or sign up at [platform.openai.com](https://platform.openai.com).",
      "Add a card and prepaid credits under [Settings → Billing](https://platform.openai.com/settings/organization/billing/overview) ($5 minimum). Turn auto-reload off unless you want it.",
      "Open [API keys](https://platform.openai.com/api-keys) and select **Create new secret key**. Owned by **You**, any project, permissions **All**. Your first key asks for a phone number.",
      "Copy the key. It's shown once.",
    ],
  },
  anthropic: {
    key: [
      "Sign in to the [Claude Console](https://platform.claude.com).",
      "Add a card and buy credits under **Settings → Billing**.",
      "Open [Settings → API keys](https://platform.claude.com/settings/keys) and create a key in the workspace you want the Gateway's calls billed to.",
      "Copy the key. It's shown once.",
    ],
  },
  gemini: {
    name: "Google Gemini",
    key: [
      "Sign in to [Google AI Studio](https://aistudio.google.com) with a Google account.",
      "Open [Get API key](https://aistudio.google.com/apikey) and select **Create API key**, in a new or an existing Google Cloud project.",
      "Restrict the key to the Gemini API (the key's settings in the Cloud console, **API restrictions**).",
      "Copy the key. Free keys have low limits; turn on billing in the project for real use.",
    ],
  },
  mistral: {
    key: [
      "Sign in to the [Mistral console](https://console.mistral.ai).",
      "Pick a plan under **Billing**: the free plan needs no card but has low limits.",
      "Open **API Keys**, select **Create new key**, and give it an expiry date you'll remember.",
      "Copy the key. It's shown once.",
    ],
  },
  groq: {
    key: [
      "Sign in to the [Groq console](https://console.groq.com).",
      "Open [API Keys](https://console.groq.com/keys) and select **Create API Key**.",
      "Copy the key. It's shown once.",
    ],
  },
  cohere: {
    key: [
      "Sign in to the [Cohere dashboard](https://dashboard.cohere.com).",
      "Open [API keys](https://dashboard.cohere.com/api-keys). A trial key is free but limited to 1,000 calls a month; create a production key for real use (it needs a card).",
      "Copy the key.",
    ],
  },
  "workers-ai": {
    blurb:
      "Cloudflare's own models, billed to your Gateway's Cloudflare account. No separate sign-up.",
    usedBy: [`${INBOX} can use it as its model provider`],
    key: [
      "In the Cloudflare dashboard, open the [Workers AI page](https://dash.cloudflare.com/?to=/:account/ai/workers-ai) of your Gateway's account.",
      "Select **Use REST API**, then **Create a Workers AI API Token**, then **Create API Token**.",
      "Copy the token. It's shown once. The account ID is already set.",
    ],
  },
  "ai-gateway": {
    name: "Cloudflare AI Gateway",
    blurb:
      "Routes your apps' model calls through Cloudflare AI Gateway in your account, for logs, caching and analytics. Your keys stay on your Gateway.",
    key: [
      "Run `everyapp ai gateway on`. It creates an AI Gateway named `everyapp` in your account, or reuses it.",
      "Optional: to require a token, turn on **Settings → Authenticated Gateway** in the AI Gateway dashboard, create a token, and run `everyapp secret set AI_GATEWAY_API_KEY`.",
    ],
  },
  dataforseo: {
    blurb: "Search data for SEO: keyword volumes, live Google results, domain rankings and backlinks. Pay per call from a prepaid balance.",
    usedBy: [`${OPENSEO} for all of its research (required)`],
    key: [
      "Sign up at [app.dataforseo.com](https://app.dataforseo.com/register) and confirm your email. New accounts get $1 of credit.",
      "Open [API Access](https://app.dataforseo.com/api-access) for your **API login** and **API password** (not your dashboard password; after 24 hours, **Send by e-mail** resends it).",
      "Leave the **IP Access** list empty.",
      "Optional, before real use: **Add Funds** ($50 minimum) and set a daily limit under [API Settings](https://app.dataforseo.com/api-settings).",
      "The key is `login:password`: the API login, a colon, then the API password.",
    ],
  },
  context: {
    name: "Context.dev",
    blurb: "Reads web pages, JavaScript included: brand data, LinkedIn profiles and clean page text. Free up to 1,000 pages a month.",
    usedBy: [`${CRM} for enriching contacts and companies, with photos and logos (optional)`, `${OPENSEO} for rendered site audits (optional)`],
    key: [
      "Sign up or sign in at [context.dev](https://www.context.dev/signup), with an email, Google or GitHub.",
      "Open [API keys](https://context.dev/dashboard/api-keys) and create a key. **Full access** is fine.",
      "Copy the key. It may be shown once.",
    ],
  },
  treg: {
    blurb:
      "One token over thousands of data APIs from many vendors: people and company enrichment, email finding, search results and scraping. Pay per call from a prepaid balance, at each vendor's own rate.",
    usedBy: [`${CRM} for enriching contacts and companies (optional)`],
    key: [
      "Sign up at [treg.to](https://treg.to). New accounts get $1 of credit.",
      "Use a team kept for this Gateway: a call can reach any vendor account the team has connected.",
      "Install Treg's CLI and sign in (`treg login`), then create a team token: `treg org agent-new <name>`.",
      "Copy the token.",
    ],
    extra: [
      {
        title: "Treg's MCP server",
        body: [
          "Treg also has an MCP server. It takes the same token, so there is nothing more to set:",
          "",
          "```bash",
          "everyapp mcp add https://treg.to/mcp/",
          "```",
          "",
          "Its tools then show up for your AI clients as `treg_<tool>`. More in [MCP apps](/docs/agent/mcp).",
        ].join("\n"),
      },
    ],
  },
  stripe: {
    key: [
      "Sign in to the [Stripe dashboard](https://dashboard.stripe.com). Switch to a sandbox to try things first.",
      "Open [Developers → API keys](https://dashboard.stripe.com/apikeys) and select **Create restricted key**.",
      "Set **Read** only on what the app needs (for example Customers, Subscriptions and Charges). Leave the rest at **None**.",
      "Select **Create key** and copy it (`rk_live_…`, or `rk_test_…` in a sandbox).",
    ],
  },
  shopify: {
    blurb:
      "One store's Admin API (GraphQL): products, orders, customers and inventory. Shopify no longer lets stores create new admin custom apps, and Dev Dashboard tokens expire after 24 hours, which the Gateway can't refresh yet.",
  },
  github: {
    blurb: "Repositories, issues, pull requests and releases. Use a token for your own repositories; let people connect their accounts for theirs.",
    key: [
      "Open [Settings → Developer settings → Fine-grained tokens → Generate new token](https://github.com/settings/personal-access-tokens/new).",
      "Name it after your Gateway and pick an expiry. Under **Resource owner**, pick the account or organization whose repositories the app reads.",
      "Under **Repository access**, choose only the repositories the app needs.",
      "Under **Permissions**, give the least the app needs (for example **Contents: Read** and **Metadata: Read**).",
      "Select **Generate token** and copy it. It's shown once.",
    ],
    connect: [
      "Open [Settings → Developer settings → OAuth Apps](https://github.com/settings/developers) and select **New OAuth App**. Make an OAuth App, not a GitHub App.",
      "Enter a name, your Gateway's address as the homepage, and the redirect URI above as the **Authorization callback URL**.",
      "Select **Register application**, then **Generate a new client secret**.",
      "Copy the **Client ID** and the client secret. The secret is shown once.",
    ],
  },
  daytona: {
    blurb:
      "Sandboxes for agents and code runs, controlled from an app: create, start, stop and delete them. A sandbox's preview URLs and its toolbox stay outside the Gateway. Self-hosted Gateways only, since one key is the whole Daytona organization's.",
    key: [
      "Sign in at [app.daytona.io](https://app.daytona.io), in a Daytona organization kept for this Gateway: any key reaches every running sandbox in its organization.",
      "Open **Keys** and select **Create Key**. Give it a name and an expiry, and pick only the permissions the apps need: `write:sandboxes` and `delete:sandboxes` to create and remove sandboxes, and the snapshot or volume ones if an app manages those. Reading sandboxes, snapshots and regions is always allowed. Leave `manage:api_keys`, `manage:secrets`, `manage:billing` and the region and runner permissions off.",
      "Copy the key and keep it somewhere safe: Daytona shows only a masked value afterwards.",
    ],
  },
  granola: {
    blurb:
      "Your meeting notes, summaries and transcripts, read only. Needs a Business or Enterprise plan. Granola's MCP server signs in with OAuth, which the Gateway can't do yet, so the Gateway uses its API key instead.",
    key: [
      "In the Granola desktop app, open **Settings → Connectors → API keys** and select **Create new key**. On Enterprise, an admin may need to turn on **API access for members** first.",
      "Pick the note scopes: **Personal notes** (yours and those shared with you) or **Public notes** (the whole workspace's). Admins can make a workspace key instead, under **Workspace API keys**: it never expires.",
      "Copy the key (`grn_…`). It's shown once.",
    ],
  },
  linear: {
    key: [
      "In Linear, open [Settings → Account → Security & access](https://linear.app/settings/account/security).",
      "Under **Personal API keys**, select **New API key**. Limit it to the permissions and teams the app needs.",
      "Copy the key. It's shown once.",
    ],
    connect: [
      "Open [Settings → API → OAuth applications](https://linear.app/settings/api/applications) in your Linear workspace and create a new application.",
      "Add the redirect URI above as a callback URL.",
      "Save, then copy the **Client ID** and **Client secret**.",
    ],
  },
  posthog: {
    key: [
      "Sign in to PostHog in the region your project lives in (US or EU).",
      "Open [Settings → Personal API keys](https://us.posthog.com/settings/user-api-keys) and select **Create personal API key**.",
      "Pick the organization or project it can reach, and only the scopes the app needs (for example **Insight: Read**).",
      "Copy the key (`phx_…`). It's shown once. It's not the project token that starts with `phc_`.",
    ],
  },
  umami: {
    key: [
      "A key can do everything its user can, so sign in as a user with view-only access to the websites your apps read.",
      "On Umami Cloud, open [Settings → API keys](https://cloud.umami.is/settings/api-keys). Self-hosted (Umami 3.4 or later), open **Settings → API keys** on your instance.",
      "Select **Create key** and copy it.",
      "Set `UMAMI_HOST` to `api.umami.is` for Cloud or your instance's host, such as `analytics.example.com`. The Gateway sends the key only to this host.",
    ],
  },
  plausible: {
    key: [
      "On Plausible Cloud the Stats API needs the Business plan. Community Edition serves it on your own host.",
      "Open [Settings → API Keys](https://plausible.io/settings/api-keys) and add a key of type **Stats API**, which only reads.",
      "Copy the key. It's shown once.",
      "Set `PLAUSIBLE_HOST` to `plausible.io` for Cloud or your Community Edition host, such as `plausible.example.com`. The Gateway sends the key only to this host.",
    ],
    writeForReads: 'Reports use `POST /api/v2/query`, so the Gateway requires `"write"` access. The Stats API key remains read-only.',
  },
  postmark: {
    key: [
      "Sign in to [Postmark](https://account.postmarkapp.com) and open the server the app sends from.",
      "Open the server's **API Tokens** tab.",
      "Copy a **Server API token**. Never the Account API token.",
    ],
  },
  sendgrid: {
    key: [
      "Sign in to [SendGrid](https://app.sendgrid.com) and open [Settings → API Keys](https://app.sendgrid.com/settings/api_keys).",
      "Select **Create API Key**, choose **Restricted Access**, and give it **Mail Send** only.",
      "Copy the key. It's shown once.",
    ],
  },
  cloudflare: {
    blurb:
      "Cloudflare's API, for an app that manages zones, DNS, Workers or storage. It's a separate token from the one your Gateway runs on.",
    key: [
      "Open [My Profile → API Tokens](https://dash.cloudflare.com/profile/api-tokens) and select **Create Token**.",
      "Give it only the permissions and zones the app needs. Never use the Global API Key. A token on your Gateway's own account can change the Gateway, so keep it narrow.",
      "Select **Continue to summary**, then **Create Token**, and copy it. It's shown once.",
    ],
  },
  google: {
    name: "Google",
    blurb:
      "One OAuth client in your Google Cloud project lets each person connect their Google account once, for the scopes your apps list: Gmail, Calendar, Search Console, Analytics and the other Google APIs. Sign in with Google is a separate client, below.",
    usedBy: [
      `${OPENSEO} for Search Console and Google Analytics (\`webmasters.readonly\` and \`analytics.readonly\`)`,
      `${CRM} for Gmail and Google Calendar (\`gmail.readonly\` and \`calendar.readonly\`)`,
    ],
    connect: [
      "Signed in to Google, [create a Cloud project](https://console.cloud.google.com/projectcreate) (for example `EveryApp`). With Google Workspace, put it in your organization.",
      "Enable the APIs your apps use: for OpenSEO, the [Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com), the [Analytics Admin API](https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com) and the [Analytics Data API](https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com); for OpenCRM, the Gmail API and the Google Calendar API.",
      "Set up the [consent screen](https://console.cloud.google.com/auth/overview): an app name people will see, a support email, and the audience: **Internal** (your Workspace only, no review) or **External**.",
      "On [Data Access](https://console.cloud.google.com/auth/scopes), add only the scopes your apps use: `webmasters.readonly` and `analytics.readonly` for OpenSEO, `gmail.readonly` and `calendar.readonly` for OpenCRM.",
      "[Create a client](https://console.cloud.google.com/auth/clients): type **Web application**, and under **Authorized redirect URIs** add the redirect URI above. Copy the **Client ID** and **Client secret**, or select **Download JSON**.",
      "**External** only: while the app is in Testing, add each person under **Audience → Test users**. Their access expires every 7 days until you publish the app. [Personal Gmail accounts](/docs/google-personal-accounts)",
    ],
  },
  microsoft: {
    name: "Microsoft",
    blurb:
      "One app registration in Microsoft Entra lets each person connect their Outlook mail, calendar and the rest of Microsoft Graph once, for the scopes your apps list. Sign in with Microsoft is a separate registration, below.",
    usedBy: [`${CRM} for Outlook mail (\`Mail.Read\`)`],
    connect: [
      "Sign in to [Microsoft Entra → App registrations](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) with an account that administers your tenant, and select **New registration**.",
      "Name it (people see the name). For **Supported account types**, choose any Entra ID tenant plus personal Microsoft accounts.",
      "Under **Redirect URI**, platform **Web**, paste the redirect URI above, and select **Register**. Copy the **Application (client) ID**.",
      "Under **API permissions → Add a permission → Microsoft Graph → Delegated**, add `User.Read` and `offline_access` (the Gateway asks for them on every connect) and the scopes your apps list, like `Mail.Read` for OpenCRM.",
      "Under **Certificates & secrets → New client secret**, add one (24 months at most) and copy its **Value** right away. Note the expiry date.",
    ],
  },
  slack: {
    blurb: "A Slack app in your workspace, so apps can post to approved channels and match people by email.",
    usedBy: [`${CRM} for team agents that post to Slack (optional)`],
    connect: [
      "Open [api.slack.com/apps](https://api.slack.com/apps) and select **Create New App**, then **From scratch → Paste a manifest**. Pick the workspace and the **JSON** tab. Paste the app's Slack manifest if it ships one (Birds does), or have your coding agent write one from the bot scopes your apps list.",
      "The manifest's `oauth_config.redirect_urls` must contain the redirect URI above. Or add it after, under **OAuth & Permissions → Redirect URLs**.",
      "If Slack shows a bot token (`xoxb-`) and an app token (`xapp-`) after creating the app, ignore them. The Gateway gets its own token when someone connects in an app.",
      "Open the app's **Basic Information → App Credentials** and copy the **Client ID** and **Client Secret**. Keep the **Signing Secret** for apps that receive Slack events: they ask for it in `everyapp configure <app>`.",
      "A \"request URL didn't respond\" warning is fine before the app is deployed. Retry it under **Event Subscriptions** once the app is live and `everyapp access on` has run.",
    ],
  },
  x: {
    name: "X",
    blurb:
      "Posts, timelines, metrics and the person's profile on X, over the v2 API. Uses OAuth 2.0 with PKCE.",
    connect: [
      "Sign in to the [X Developer Console](https://console.x.com) and create a Project and an App inside it. Add prepaid API credits under Billing, or API calls return 402.",
      "Open the App's **User authentication settings** and turn on **OAuth 2.0**. Choose **Web App, Automated App or Bot** (Confidential Client) and set the **App permissions** your apps need (**Read**, or **Read and write**).",
      "Under **Callback URI / Redirect URL**, add the redirect URI above, enter your Gateway's address as the **Website URL**, and save.",
      "Copy the **OAuth 2.0 Client ID** and **Client Secret**. The secret is shown once. Ignore the OAuth 1.0a Consumer Keys and the App-only Bearer Token.",
    ],
  },
  email: {
    name: "Email sending",
    blurb:
      "Sends your Gateway's mail (invitations, password resets) and your apps' mail, through Cloudflare Email Sending (the default) or Resend. Optional: without it, invitations give you a link to share.",
    usedBy: [`${INBOX} to send replies (required)`, `${ANALYTICS} for reports and alerts (optional)`],
    extra: [
      {
        title: "Cloudflare Email Sending",
        body: [
          "The default, with no key. Your domain must be on Cloudflare DNS in the Gateway's account, on Workers Paid.",
          "",
          "1. In the dashboard, open [Email Service → Email Sending](https://dash.cloudflare.com/?to=/:account/email-service/sending) and select **Onboard Domain**.",
          "2. Pick your domain (or a subdomain like `mail.example.com`), review the DNS records it adds, and confirm.",
          "3. Wait until the domain is listed under Email Sending, usually 5 to 15 minutes. Then set the sender, below.",
        ].join("\n"),
      },
      {
        title: "Resend",
        body: [
          "If you already use [Resend](https://resend.com).",
          "",
          "1. Open [Domains](https://resend.com/domains), select **Add Domain**, and add the domain you'll send from. **Sign in to Cloudflare** adds the DNS records for you.",
          "2. Wait for the domain to show **Verified**.",
          "3. Open [API Keys](https://resend.com/api-keys), select **Create API Key** with **Sending access**, and copy it (`re_…`). It's shown once.",
          "4. Set it, then the sender, below:",
          "",
          "```bash",
          "everyapp secret set RESEND_API_KEY",
          "```",
        ].join("\n"),
      },
      {
        title: "Set the sender",
        body: [
          "The address mail comes from and the name people see:",
          "",
          "```bash",
          "everyapp secret set EMAIL_FROM",
          "everyapp secret set EMAIL_FROM_NAME",
          "```",
          "",
          "For example `noreply@example.com` and your company's name. If both providers are set up, `EMAIL_PROVIDER` (`cloudflare` or `resend`) picks one.",
          "",
          "An app that sends as its own addresses, like OpenMail, needs them allowed: `everyapp email set --sender '*@example.com'`.",
        ].join("\n"),
      },
      {
        title: "Check it worked",
        body: [
          "`everyapp email show` prints the provider and the sender. Then invite someone from **Manage workspace → People**: the invitation should arrive.",
          "",
          "Apps ask for it with `capabilities: { email: { access: \"write\", why: \"…\" } }` and send with `sendEmail()`. More in [Email](/docs/agent/email).",
        ].join("\n"),
      },
    ],
  },
};
