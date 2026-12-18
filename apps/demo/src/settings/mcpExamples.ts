import type { Workspace } from "./workspace";

// Fictional permissions for the demo. The Gateway derives the access label
// from these same scopes when it renders the account and its details.
const posthogResources = [
  "projects",
  "events",
  "insights",
  "dashboards",
  "cohorts",
  "persons",
  "groups",
  "annotations",
  "actions",
  "surveys",
  "experiments",
  "feature_flags",
  "recordings",
  "funnels",
  "trends",
  "reports",
  "alerts",
  "notebooks",
  "queries",
  "web_analytics",
  "goals",
  "metrics",
  "sources",
  "destinations",
  "sessions",
  "paths",
  "retention",
];

const examples = [
  {
    id: "context",
    name: "Context",
    description: "Research companies and contacts before a sales call.",
    scopes: ["research:read", "research:write"],
    hoursAgo: 1,
    question: "What’s new at Larkspur Café?",
    answer:
      "Mara Vale is opening a second location on Alder Street in Portland.",
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    description: "Manage narration for brewing guides.",
    scopes: [
      "voices:list",
      "voices:preview",
      "models:list",
      "speech:generate",
      "speech:stream",
      "audio:download",
      "history:list",
      "projects:view",
    ],
    hoursAgo: 14 * 24,
    question: "Which brewing guides have a voiceover?",
    answer:
      "The espresso and pour-over guides have narration. The cold brew guide still needs a recording.",
  },
  {
    id: "posthog",
    name: "PostHog",
    description: "Check how visitors use the wholesale inquiry form.",
    scopes: posthogResources.flatMap((resource) =>
      ["list", "view", "create", "edit", "delete", "export"].map(
        (action) => resource + ":" + action,
      ),
    ),
    hoursAgo: 24,
    question: "How many visitors finished the wholesale form last week?",
    answer:
      "Of 48 visitors who started the form, 32 submitted it. Most drop-offs happened at the delivery address.",
  },
  {
    id: "stripe",
    name: "Stripe",
    description: "Look up payments and invoices for wholesale orders.",
    scopes: ["invoices:view"],
    hoursAgo: 28,
    question: "Has North Pier Bakery paid its last invoice?",
    answer:
      "Yes. The $420 invoice for its latest coffee order was paid on Tuesday.",
  },
];

export function mcpExample(id: string) {
  return examples.find((example) => example.id === id);
}

// Run once for both new and saved workspaces. A removed example stays removed.
export function addMcpExamples(w: Workspace, now: number) {
  if (w.mcpExamplesAdded) return;
  for (const { id, name, description, hoursAgo } of examples) {
    const provider = w.providers.find((p) => p.id === id);
    if (
      provider?.custom ||
      w.mcp.some(
        (server) => server.id === id || server.name.toLowerCase() === id,
      )
    )
      continue;
    // Stripe was already in the demo's provider catalog.
    if (provider) provider.ready = true;
    else
      w.providers.push({
        id,
        name,
        ready: true,
        apps: [],
        oauth: id === "context",
      });
    w.mcp.push({ id, name, description, enabled: true });
    w.accounts.push({
      id,
      provider: id,
      permissions: name,
      user: "ellis",
      apps: [],
      last: now - hoursAgo * 3_600_000,
      linked: true,
    });
  }
  w.mcpExamplesAdded = true;
}
