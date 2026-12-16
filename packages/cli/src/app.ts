import chalk from "chalk";
import {
  buildApplication,
  buildRouteMap,
  generateHelpTextForAllCommands,
  text_en,
  type Application,
  type Command,
  type CommandContext,
  type RouteMap,
} from "@stricli/core";
import { cliVersion as version, versionLine as versionText } from "@/lib/version";
import {
  argumentProblem,
  ArgumentErrorCode,
  commandPath,
  unknownCommand,
  type ArgumentProblem,
} from "./argumentErrors";
import { accessRoutes } from "./commands/access/command";
import { callCommand } from "./commands/call/command";
import { configureCommand } from "./commands/configure/command";
import { createCommand } from "./commands/create/command";
import { dbRoutes } from "./commands/db/command";
import { deleteCommand } from "./commands/delete/command";
import { deployCommand } from "./commands/deploy/command";
import { deployTokenRoutes } from "./commands/deployToken/command";
import { docsCommand } from "./commands/docs/command";
import { devRoutes } from "./commands/dev/command";
import { emailRoutes } from "./commands/email/command";
import { eventsRoutes } from "./commands/events/command";
import { installCommand } from "./commands/install/command";
import { loginCommand } from "./commands/login/command";
import { logoutCommand } from "./commands/logout/command";
import { mcpRoutes } from "./commands/mcp/command";
import { providerRoutes } from "./commands/provider/command";
import { aiRoutes } from "./commands/ai/command";
import { releaseCommand } from "./commands/release/command";
import { secretRoutes } from "./commands/secret/command";
import { setupCommand } from "./commands/setup/command";
import { signinRoutes } from "./commands/signin/command";
import { statusCommand } from "./commands/status/command";
import { teardownCommand } from "./commands/teardown/command";
import { telemetryCommand } from "./commands/telemetry/command";
import { updateCommand } from "./commands/update/command";
import { workspaceRoutes } from "./commands/workspace/command";
import { errorMessage } from "./lib/errors";
import { CLI } from "./lib/output/command";

const routes = buildRouteMap({
  routes: {
    create: createCommand,
    dev: devRoutes,
    deploy: deployCommand,
    release: releaseCommand,
    db: dbRoutes,
    teardown: teardownCommand,
    login: loginCommand,
    logout: logoutCommand,
    setup: setupCommand,
    update: updateCommand,
    install: installCommand,
    "deploy-token": deployTokenRoutes,
    configure: configureCommand,
    status: statusCommand,
    delete: deleteCommand,
    access: accessRoutes,
    signin: signinRoutes,
    secret: secretRoutes,
    provider: providerRoutes,
    ai: aiRoutes,
    mcp: mcpRoutes,
    email: emailRoutes,
    events: eventsRoutes,
    telemetry: telemetryCommand,
    workspace: workspaceRoutes,
    call: callCommand,
    docs: docsCommand,
  },
  // `everyapp provider …` was `mcp`'s name until 2026-10-24; it is the
  // provider registry's group now, and its hidden `on|off` run `mcp on|off`
  // through launch week for documents that still say them.
  docs: {
    brief: "Deploy and run EveryApp apps on your own Cloudflare account.",
  },
});

/** The routes as the argument-error helpers walk them, whatever each command's flags. */
const routeMap = routes as unknown as RouteMap<CommandContext>;

/**
 * Every path the router answers to ("status", "secret set", "secret ls"),
 * groups and aliases included: what a document may tell someone to run
 * (lib/app/setupSkills.test.ts checks the setup files).
 */
export function commandPaths(): string[] {
  const paths: string[] = [];
  const walk = (target: RouteMap<CommandContext> | Command<CommandContext>, prefix: string[]) => {
    if (prefix.length > 0) paths.push(prefix.join(" "));
    if (!("getAllEntries" in target)) return;
    // A group's default command is the group itself (`dev`, not `dev run`).
    const runs = target.getDefaultCommand();
    for (const entry of target.getAllEntries()) {
      if (entry.target === runs) continue;
      for (const name of [entry.name.original, ...entry.aliases]) walk(entry.target, [...prefix, name]);
    }
  };
  walk(routeMap, []);
  return paths;
}

/**
 * The commands `everyapp --help` lists, by what the person is doing:
 * building an app of their own, running the Gateway and the apps on it,
 * or managing the people and apps of its workspace.
 */
const GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["BUILD AN APP", ["create", "dev", "deploy", "release", "db"]],
  [
    "RUN A GATEWAY",
    [
      "login",
      "logout",
      "setup",
      "update",
      "install",
      "deploy-token",
      "configure",
      "status",
      "delete",
      "access",
      "signin",
      "secret",
      "provider",
      "ai",
      "mcp",
      "email",
      "events",
      "telemetry",
      "teardown",
    ],
  ],
  ["MANAGE THE WORKSPACE", ["workspace", "call"]],
];

/** What `everyapp <group> --help` shows as examples. */
const GROUP_EXAMPLES: Readonly<Record<string, readonly string[]>> = {
  secret: [
    "secret set GITHUB_TOKEN",
    "secret set GITHUB_TOKEN --from-env GH_TOKEN",
    "secret set MAIN_SECRET --app analytics",
    "secret list crm",
  ],
  email: ["email show", "email set --sender '*@mail.example.com'", "email unset inbound"],
  events: [
    "events add https://hooks.example.com/everyapp --events cap.*,member.*",
    "events add --email admins --events cap.*",
    "events test sub_…",
    "events deliveries --dead",
  ],
  access: ["access on", "access show", "access off"],
  "deploy-token": ["deploy-token add", "deploy-token add --gateway https://apps.example.com", "deploy-token remove"],
  signin: [
    "signin list",
    "signin show google",
    "signin add google",
    "signin add github --client-id Iv1.0123456789abcdef --client-secret-from-env GITHUB_SECRET --json",
    "signin remove github",
  ],
  provider: ["provider list", "provider add openrouter", "provider add google-workspace", "provider add stripe.json", "provider connections", "provider link composio"],
  ai: ["ai show", "ai default openrouter", "ai default openrouter/anthropic/claude-sonnet-5.5", "ai gateway on"],
  mcp: [
    "mcp list",
    "mcp on dataforseo",
    "mcp add https://treg.to/mcp/ --auth bearer",
    "mcp show treg",
    "mcp off treg",
  ],
  db: ["db migrate", "db query 'select count(*) from todos'"],
  workspace: [
    "workspace rename 'Acme Corp'",
    "workspace users",
    "workspace role sam@example.com owner",
    "workspace role sam@example.com member",
    "workspace invite ann@example.com --role admin",
    "workspace app access crm --add ann@example.com",
    "workspace group members Sales --set ann@example.com --set bob@example.com",
    "workspace usage --month 2026-10 --json",
  ],
};

/** What a group's help says under its brief, where one line isn't enough. */
const GROUP_NOTES: Readonly<Record<string, readonly string[]>> = {
  email: [
    "Invites, and apps that don't set their own senders, send as the Gateway's sender.",
    `Set it with: ${CLI} secret set EMAIL_FROM EMAIL_FROM_NAME`,
  ],
  workspace: [
    "Manage members, groups, installed apps, access tokens, usage and activity from the terminal.",
    "Each command is one of the Gateway's own tools (everyapp_workspace_*), run as you in your",
    `organization: EVERYAPP_TOKEN, or the sign-in ${CLI} login --gateway <url> keeps (the first`,
    "command asks for it in the browser). reset-link alone works under the Cloudflare login: the",
    "way back in for a locked-out owner.",
    `Depth-two groups have their own help: ${CLI} workspace group --help, app, token, connection.`,
  ],
  events: [
    "Each webhook is signed: X-EveryApp-Signature, HMAC-SHA256 over <t>.<body>; verify it with the snippet on /docs/events.",
    "Each command is one of the Gateway's own tools (everyapp_workspace_events*), run as you.",
  ],
};

const briefOf = (input: string) => routes.getRoutingTargetForInput(input)!.brief;

/**
 * `everyapp`, `everyapp --help`: the commands by group, a few examples,
 * and where flags are. Every command is written as the person runs it
 * (`pnpm everyapp …` from a checkout).
 */
export function rootHelp(): string {
  const width = Math.max(...GROUPS.flatMap(([, names]) => names.map((n) => n.length)));
  const section = (title: string, names: readonly string[]) => [
    "",
    chalk.bold(title),
    ...names.map((n) => `  ${n.padEnd(width)}  ${briefOf(n)}`),
  ];
  return [
    routes.brief,
    "",
    chalk.bold("USAGE"),
    `  ${CLI} <command> [flags]`,
    ...GROUPS.flatMap(([title, names]) => section(title, names)),
    "",
    chalk.bold("FLAGS"),
    "  -h, --help      Show help for everyapp or a command",
    "  -v, --version   Show everyapp's version",
    "      --no-color  Print without colors (also NO_COLOR=1)",
    "",
    chalk.bold("EXAMPLES"),
    `  $ ${CLI} setup --domain apps.example.com`,
    `  $ ${CLI} create todo`,
    `  $ ${CLI} deploy`,
    `  $ ${CLI} install https://github.com/<owner>/<repo>`,
    `  $ ${CLI} configure crm`,
    "",
    `Run ${chalk.bold(`${CLI} <command> --help`)} for a command's flags.`,
    `Stuck? Ask in Discord: https://discord.gg/c9uGs3cFXr`,
    "",
  ].join("\n");
}

/**
 * `everyapp secret`, `everyapp secret --help`: what the group is for, its
 * commands, examples, and where their flags are; null when `args` don't
 * name just a group.
 */
export function groupHelp(args: readonly string[]): string | null {
  const rest = args.filter((arg) => arg !== "--help" && arg !== "-h");
  if (rest.length !== 1 || args.length - rest.length > 1) return null;
  const { path, target } = commandPath(routeMap, rest, { defaults: false });
  if (path.length !== 1 || !("getAllEntries" in target)) return null;
  const group = path[0]!;
  // A group that is also a command (`dev`, whose hidden default runs the
  // app) shows that command's help, then the group's other commands.
  const runs = target.getDefaultCommand();
  // Typed bare (`everyapp dev`), it runs.
  if (runs) return rest.length < args.length ? defaultCommandHelp(group, runs, target) : null;
  // The examples and notes are keyed by the group's own name; an alias of a
  // group gets the same help, under the name typed.
  const canonical =
    routeMap.getAllEntries().find((entry) => entry.target === target)?.name.original ?? group;
  const entries = target.getAllEntries().filter((entry) => !entry.hidden);
  const width = Math.max(...entries.map((entry) => entry.name.original.length));
  const examples = GROUP_EXAMPLES[canonical] ?? [];
  const notes = GROUP_NOTES[canonical] ?? [];
  return [
    `${target.brief}.`,
    ...(notes.length > 0 ? ["", ...notes] : []),
    "",
    chalk.bold("USAGE"),
    `  ${CLI} ${group} <command> [flags]`,
    "",
    chalk.bold("COMMANDS"),
    ...entries.map((entry) => `  ${entry.name.original.padEnd(width)}  ${entry.target.brief}`),
    ...(examples.length > 0
      ? ["", chalk.bold("EXAMPLES"), ...examples.map((example) => `  $ ${CLI} ${example}`)]
      : []),
    "",
    `Run ${chalk.bold(`${CLI} ${group} <command> --help`)} for its flags.`,
    "",
  ].join("\n");
}

/** `everyapp dev --help`: the default command's help as `everyapp dev`, and the group's commands. */
function defaultCommandHelp(
  group: string,
  runs: Command<CommandContext>,
  target: RouteMap<CommandContext>,
): string {
  const entries = target.getAllEntries().filter((entry) => !entry.hidden);
  // stricli's help leaves hidden routes out, so the command's own help
  // comes from an application whose root it is, named as it is typed.
  const [[, help]] = generateHelpTextForAllCommands(
    buildApplication(runs, {
      name: `${CLI} ${group}`,
      scanner: { allowArgumentEscapeSequence: true, caseStyle: "allow-kebab-for-camel" },
      documentation: { caseStyle: "convert-camel-to-kebab", disableAnsiColor: true },
    }),
  ) as [[string, string]];
  const width = Math.max(...entries.map((entry) => entry.name.original.length));
  return [
    help.trimEnd(),
    "",
    chalk.bold("COMMANDS"),
    ...entries.map((entry) => `  ${entry.name.original.padEnd(width)}  ${entry.target.brief}`),
    "",
    `Run ${chalk.bold(`${CLI} ${group} <command> --help`)} for its flags.`,
    "",
  ].join("\n");
}

/** `everyapp --version`: the version, and the commit when it runs from a checkout. */
export function versionLine(): string {
  return `${versionText()}\n`;
}

/**
 * The application, with every problem stricli finds in the arguments (an
 * unknown command or flag, a bad value) handed to `report` as an
 * {@link ArgumentProblem} instead of written by stricli; `color` says
 * whether its help may use color. Its name is the invocation the person
 * used (`CLI`), so usage lines say what to type.
 */
export function buildApp({
  color,
  args,
  report,
}: {
  color: boolean;
  /** The arguments it runs with, for what the problems name. */
  args: readonly string[];
  report: (problem: ArgumentProblem) => void;
}): Application<CommandContext> {
  const reported = (problem: ArgumentProblem) => {
    report(problem);
    // stricli writes what this returns; the report said it already.
    return "";
  };
  const failed = (exc: unknown) =>
    reported({
      code: ArgumentErrorCode.CommandFailed,
      message: errorMessage(exc),
      data: {},
    });
  return buildApplication(routes, {
    name: CLI,
    versionInfo: { currentVersion: version },
    scanner: {
      allowArgumentEscapeSequence: true,
      caseStyle: "allow-kebab-for-camel",
    },
    documentation: {
      caseStyle: "convert-camel-to-kebab",
      disableAnsiColor: !color,
    },
    localization: {
      loadText: () => ({
        ...text_en,
        exceptionWhileParsingArguments: (exc) => reported(argumentProblem(routeMap, args, exc)),
        noCommandRegisteredForInput: ({ input }) => reported(unknownCommand(routeMap, args, input)),
        exceptionWhileLoadingCommandFunction: failed,
        exceptionWhileRunningCommand: failed,
        commandErrorResult: failed,
      }),
    },
  }) as unknown as Application<CommandContext>;
}
