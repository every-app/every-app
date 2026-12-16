/**
 * Every string of "Connect your agent", in one place like FIRST_SCREEN
 * (firstScreen.ts): the sidebar item, its dialog and the block above the AI
 * connections list. The commands follow /docs/connect-ai and each client's
 * own docs (Codex: `codex mcp add --url`, `codex mcp login`; Cursor:
 * `mcp.json` with a `url`); check them there before changing one.
 */

/** The person's page on connecting Claude, ChatGPT and Claude Code. */
export const CONNECT_AI_DOCS_URL = "https://everyapp.com/docs/connect-ai";

type ConnectClientId = "claude" | "claude-code" | "codex" | "cursor" | "other";

export interface ConnectStep {
  /** What to do. */
  text: string;
  detail?: string | ((address: string) => string);
  /** The command, file or address to paste, from this Gateway's /mcp address. */
  code?: (address: string) => string;
}

interface ConnectClient {
  id: ConnectClientId;
  /** The tab's label. */
  label: string;
  /** Numbered under the tab, as many as the client needs. */
  steps: readonly ConnectStep[];
}

/** The shared sign-in step: the Gateway's sign-in page asks which apps. */
const SIGN_IN = "Sign in and choose which apps it can use";

export const CODEX = {
  location: "Where does Codex run?",
  local: "On this computer",
  remote: "On another computer",
  saved: "I’ve already added everyapp",
  transfer:
    "Use only the latest link you opened from your remote terminal. After Allow, localhost or 127.0.0.1 points to this computer, so the page may not load. If Codex confirms sign-in, stop. If that same terminal is still waiting at “Callback URL (input hidden)”, copy the full localhost or 127.0.0.1 address from the address bar, including http:// and everything after the question mark. Paste it only into that prompt and press Enter. Keep it out of chat, commands, logs and Every App.",
} as const;

const checkAccess: ConnectStep = {
  text: "Check access in a new Codex session",
  detail:
    "Ask Codex to run everyapp_list_apps. Check that an app you allowed, such as OpenMail, has at least one tool. This won’t open any mail.",
};

// Adding a server can start OAuth. A remote user needs to save the URL
// without starting that login so they can use login --no-browser instead.
export function codexSteps(
  location: "local" | "remote",
  saved = false,
): ConnectStep[] {
  const remote = location === "remote";
  const steps: ConnectStep[] = [];
  if (saved) {
    steps.push({
      text: "Check before signing in again",
      detail: (address) =>
        `Check that codex mcp get everyapp shows ${address}. Stop if the address differs. In a new session, ask Codex to run everyapp_list_apps. If it returns a list, you’re signed in. Check the app’s tools below.`,
    });
  } else if (remote) {
    steps.push({
      text: "On the other computer, add this once to ~/.codex/config.toml",
      code: (address) => `[mcp_servers.everyapp]\nurl = "${address}"`,
    });
  } else {
    steps.push({
      text: "Run this once in your terminal",
      code: (address) => `codex mcp add everyapp --url ${address}`,
      detail: `To retry or if sign-in doesn’t start, select “${CODEX.saved}” above.`,
    });
  }
  if (remote || saved) {
    steps.push({
      text: remote
        ? "If sign-in is needed, run this in the remote terminal"
        : "If sign-in is needed, run this in your terminal",
      detail:
        "To retry after cancellation, denial or an invalid address, close old tabs and stop any pending login with Ctrl+C. Run only this command.",
      code: () =>
        remote
          ? "codex mcp login everyapp --no-browser"
          : "codex mcp login everyapp",
    });
  }
  steps.push({
    text: remote
      ? "Open the link on your laptop and choose which apps to allow"
      : "Use only the latest link from your terminal and choose which apps to allow",
    detail: remote
      ? CODEX.transfer
      : "Your browser should return to Codex automatically. Check your terminal for confirmation.",
  });
  steps.push(checkAccess);
  return steps;
}

export const CONNECT_AGENT_COPY = {
  /** The sidebar item and the dialog's title. */
  title: "Connect your agent",
  clients: [
    {
      id: "claude",
      label: "Claude & ChatGPT",
      steps: [
        { text: "Copy this URL", code: (address) => address },
        { text: "In Claude or ChatGPT, add a custom connector and paste it" },
        { text: SIGN_IN },
      ],
    },
    {
      id: "claude-code",
      label: "Claude Code",
      steps: [
        {
          text: "Run this in a terminal",
          code: (address) =>
            `claude mcp add --transport http everyapp ${address}`,
        },
        { text: "Type /mcp, choose everyapp, then Authenticate" },
        { text: SIGN_IN },
      ],
    },
    {
      id: "codex",
      label: "Codex",
      steps: codexSteps("local"),
    },
    {
      id: "cursor",
      label: "Cursor",
      steps: [
        {
          text: "Add this to ~/.cursor/mcp.json",
          code: (address) =>
            JSON.stringify(
              { mcpServers: { everyapp: { url: address } } },
              null,
              2,
            ),
        },
        { text: "Sign in when Cursor asks" },
      ],
    },
    {
      id: "other",
      label: "Other",
      steps: [
        { text: "Add an MCP server with this URL", code: (address) => address },
        { text: SIGN_IN },
      ],
    },
  ] satisfies readonly ConnectClient[],
  /** Under the Other tab, for tools that can't sign in, by the reader's role. */
  token: {
    manager: "Can't sign in? Use a token:",
    managerLink: "Settings → Access tokens",
    member: "Can't sign in? Ask an owner or admin for a token.",
  },
  connectionsLink: "See or revoke connections",
  docsLink: "Docs",
} as const;
