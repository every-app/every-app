import { ExitCode, run } from "@stricli/core";
import { describe, expect, it } from "vitest";
import { buildApp, commandPaths, groupHelp, rootHelp, versionLine } from "./app";
import { mcpRoutes } from "./commands/mcp/command";
import type { ArgumentProblem } from "./argumentErrors";
import { buildContext } from "./context";
import { CLI } from "./lib/output/command";

/** Run everyapp's parser on `args`: what it reports, and stricli's exit code. */
async function parse(...args: string[]) {
  const problems: ArgumentProblem[] = [];
  const app = buildApp({ color: false, args, report: (problem) => problems.push(problem) });
  const stricliProcess = { stdout: { write: () => true }, stderr: { write: () => true }, env: {}, exitCode: undefined as number | undefined };
  await run(app, args, buildContext(stricliProcess as unknown as NodeJS.Process));
  return { problems, exitCode: stricliProcess.exitCode };
}

describe("argument problems", () => {
  it("names an unknown command, a close match, and where the commands are", async () => {
    await expect(parse("frobnicate")).resolves.toEqual({
      problems: [{ code: "UNKNOWN_COMMAND", message: "Unknown command frobnicate", data: { help: "pnpm everyapp --help" } }],
      // 251 once the process exits.
      exitCode: ExitCode.UnknownCommand,
    });
    expect((await parse("creat")).problems[0]!.data).toEqual({
      didYouMean: "pnpm everyapp create",
      help: "pnpm everyapp --help",
    });
    expect((await parse("secret", "frob")).problems[0]).toEqual({
      code: "UNKNOWN_COMMAND",
      message: "Unknown command secret frob\nsecret has set, unset and list.",
      data: { help: "pnpm everyapp secret --help" },
    });
    // Another tool's word for a command the group has: `mcp status` is `mcp list`.
    expect((await parse("mcp", "status")).problems[0]!.data).toEqual({
      didYouMean: "pnpm everyapp mcp list",
      help: "pnpm everyapp mcp --help",
    });
    expect((await parse("mcp", "login")).problems[0]!.data["didYouMean"]).toBe("pnpm everyapp mcp connect");
  });

  it("names an unknown flag for its command, with a suggestion only when it is close", async () => {
    expect(await parse("create", "--bogus")).toEqual({
      problems: [
        { code: "UNKNOWN_FLAG", message: "Unknown flag --bogus for create", data: { help: "pnpm everyapp create --help" } },
      ],
      // 252 once the process exits.
      exitCode: ExitCode.InvalidArgument,
    });
    expect((await parse("create", "--jsn")).problems[0]!.data).toMatchObject({ didYouMean: "--json" });
    expect((await parse("create", "-x")).problems[0]!.message).toBe("Unknown flag -x for create");
  });

  it("rejects the retired --sign-out flag before starting a Gateway login", async () => {
    const result = await parse("login", "--gateway", "https://apps.example.invalid", "--sign-out");
    expect(result.exitCode).toBe(ExitCode.InvalidArgument);
    expect(result.problems).toMatchObject([{ code: "UNKNOWN_FLAG", message: "Unknown flag --sign-out for login" }]);
  });

  it("says what is wrong with a value, in the words a person typed", async () => {
    expect((await parse("create", "--yes=maybe")).problems[0]).toEqual({
      code: "INVALID_VALUE",
      message:
        "--yes is a switch and takes no value\nA value never goes on the command line: it lands in the shell's history and the process list. Rotate it if it was real.",
      data: { fix: "use --yes or --no-yes" },
    });
    expect((await parse("dev", "--port", "many")).problems[0]).toMatchObject({
      code: "INVALID_VALUE",
      message: expect.stringMatching(/^--port can't be "many"\n/),
    });
  });

  it("shows where a missing or extra argument goes", async () => {
    expect((await parse("install")).problems[0]).toEqual({
      code: "MISSING_ARGUMENT",
      message: "Missing the source",
      data: { usage: "pnpm everyapp install <source> [flags]" },
    });
    expect((await parse("create", "a", "b")).problems[0]).toEqual({
      code: "TOO_MANY_ARGUMENTS",
      message: 'create takes one argument, but got another: "b"',
      data: { usage: "pnpm everyapp create [<name or path>] [flags]" },
    });
    expect((await parse("deploy", "https://github.com/acme/todo")).problems[0]).toEqual({
      code: "TOO_MANY_ARGUMENTS",
      message: 'deploy takes no arguments (got "https://github.com/acme/todo")',
      data: { usage: "pnpm everyapp deploy [flags]" },
    });
    expect((await parse("secret", "set", "GITHUB_TOKEN", "--from-env")).problems[0]).toMatchObject({
      code: "MISSING_FLAG_VALUE",
      message: "--from-env needs a value",
    });
  });


  it("never echoes an argument that may be a value: NAME=value is cut at its =, a switch's value isn't shown", async () => {
    const extra = (await parse("configure", "crm", "OPENAI_API_KEY=sk-live-abc123")).problems[0];
    expect(extra).toMatchObject({ code: "TOO_MANY_ARGUMENTS" });
    expect(extra!.message).toBe(
      'configure takes one argument, but got another: "OPENAI_API_KEY=…"\nA value never goes on the command line: it lands in the shell\'s history and the process list. Rotate it if it was real.',
    );
    expect(extra!.message).not.toContain("sk-live");
    const switched = (await parse("configure", "crm", "--from-env=sk-live-abc123")).problems[0];
    expect(switched).toMatchObject({ code: "INVALID_VALUE", data: { fix: "use --from-env or --no-from-env" } });
    expect(switched!.message).toBe(
      "--from-env is a switch and takes no value\nA value never goes on the command line: it lands in the shell's history and the process list. Rotate it if it was real.",
    );
    expect(switched!.message).not.toContain("sk-live");
  });

  it("refuses a value typed with --secret, wherever it lands, and never shows it back", async () => {
    for (const args of [
      ["events", "add", "https://hooks.example.com/x", "--secret", "hunter2-hunter2-hunter2"],
      ["events", "add", "--secret", "hunter2-hunter2-hunter2", "https://hooks.example.com/x"],
      ["events", "add", "https://hooks.example.com/x", "--secret=hunter2-hunter2-hunter2"],
    ]) {
      const { problems, exitCode } = await parse(...args);
      expect(problems[0]).toMatchObject({
        code: "VALUE_ON_COMMAND_LINE",
        message: expect.stringMatching(/^--secret takes no value on the command line\nA value never goes on the command line/),
        data: { fix: expect.stringContaining("--secret-from-env <VAR>") },
      });
      expect(JSON.stringify(problems)).not.toContain("hunter2");
      expect(exitCode).toBe(ExitCode.InvalidArgument);
    }
  });

  it("tells a required flag never given from a flag typed without a value, and names it in the usage", async () => {
    expect((await parse("teardown", "--dry-run")).problems[0]).toEqual({
      code: "MISSING_FLAG_VALUE",
      message: "teardown needs --account-id <id>",
      data: { usage: "pnpm everyapp teardown --account-id <id> [flags]", help: "pnpm everyapp teardown --help" },
    });
    expect((await parse("teardown", "--account-id")).problems[0]).toMatchObject({
      code: "MISSING_FLAG_VALUE",
      message: "--account-id needs a value",
    });
  });

  it.each(["setup", "update", "deploy", "install"])("rejects the retired DNS override on %s", async (command) => {
    const args = command === "install" ? ["https://github.com/acme/todo"] : [];
    const { problems } = await parse(command, ...args, "--force-dns");
    expect(problems[0]).toMatchObject({ code: "UNKNOWN_FLAG", message: `Unknown flag --force-dns for ${command}` });
  });

  it("lets install take over what deploy can, so a takeover's rerun parses", async () => {
    const takeovers = ["--allow-delete-durable-object-data", "--allow-delete-workflows", "--enable-email-routing"];
    for (const command of ["deploy", "install"]) {
      const args = command === "install" ? ["https://github.com/acme/todo"] : [];
      // The command is loaded (and would run) once the arguments parse; a
      // bad flag is reported before the loader runs. `--no-wait --yes` alone
      // exercise the loader's import without the argument check failing.
      const { problems } = await parse(command, ...args, ...takeovers, "--bogus");
      expect(problems).toEqual([
        { code: "UNKNOWN_FLAG", message: `Unknown flag --bogus for ${command}`, data: { help: `pnpm everyapp ${command} --help` } },
      ]);
    }
  });

  it("asks for at least one of a list of arguments, each checked", async () => {
    expect((await parse("secret", "set")).problems[0]).toEqual({
      code: "MISSING_ARGUMENT",
      message: "Name at least one secret or Gateway setting",
      data: { usage: "pnpm everyapp secret set <name>... [flags]" },
    });
    expect((await parse("email", "unset")).problems[0]).toEqual({
      code: "MISSING_ARGUMENT",
      message: "Name at least one list to clear: senders or inbound",
      data: { usage: "pnpm everyapp email unset <senders|inbound>... [flags]" },
    });
    expect((await parse("email", "unset", "--inbound")).problems[0]!.code).toBe("UNKNOWN_FLAG");
    expect((await parse("email", "unset", "everything")).problems[0]).toMatchObject({
      code: "INVALID_VALUE",
      message: '"everything" won\'t do for <senders|inbound>\nUse senders, inbound, or both.',
    });
  });
});

describe("the command tree", () => {
  it("has the build verbs, the run verbs, and nothing hidden", () => {
    const paths = commandPaths();
    for (const route of ["create", "dev", "deploy", "release", "db migrate", "login", "logout", "setup", "update", "install", "configure", "status", "delete", "access on", "secret set", "email show", "events add", "events list", "events remove", "events enable", "events disable", "events test", "events deliveries", "events redeliver", "events types", "workspace rename", "workspace role"]) {
      expect(paths).toContain(route);
    }
    for (const gone of ["gateway", "gateway deploy", "workflow", "completion"]) {
      expect(paths).not.toContain(gone);
    }
  });
});

describe("help", () => {
  it("lists the commands by what the person is doing, as they run everyapp", () => {
    const help = rootHelp();
    expect(help).toMatch(/\nBUILD AN APP\n  create {2,}Create .*\n  dev /);
    expect(help).toMatch(/\nRUN A GATEWAY\n  login {2,}Log in .*\n  logout {2,}Log out .*\n  setup {2,}Install or repair the Gateway\n  update {2,}Update the Gateway to a newer release\n  install /);
    expect(help).toMatch(
      /\n  email {2,}.*\n  events {2,}Send the Gateway's events to Slack, Zapier, n8n or your own endpoint \(signed\), or by email\n  telemetry {2,}See the daily usage report this Gateway sends Every App, or turn it off\n  teardown /,
    );
    expect(help).toMatch(/\nMANAGE THE WORKSPACE\n  workspace /);
    expect(help).toContain(`USAGE\n  ${CLI} <command> [flags]`);
    expect(help).toContain(`  $ ${CLI} install https://github.com/<owner>/<repo>`);
    expect(help).not.toContain("completion");
    expect(help).not.toContain("--help-all");
  });

  it("shows a group's commands and examples for the group alone, or with --help", () => {
    for (const args of [["secret"], ["secret", "--help"], ["db"], ["access"]]) {
      expect(groupHelp(args)).toMatch(
        new RegExp(`^.+\\.\\n\\nUSAGE\\n  ${CLI} \\w+ <command> \\[flags\\]\\n\\nCOMMANDS\\n`),
      );
    }
    expect(groupHelp(["secret"])).toContain(`  $ ${CLI} secret set GITHUB_TOKEN`);
    // `provider` is the provider registry's group; its `on` and `off` still
    // run (`mcp on|off`, through launch week), and its help doesn't list them.
    expect(groupHelp(["provider"])).toContain(`  $ ${CLI} provider add stripe.json`);
    expect(groupHelp(["provider"])).toContain(`${CLI} provider <command> [flags]`);
    expect(groupHelp(["provider"])).toMatch(/\n {2}add {2,}Add a provider and set its key/);
    expect(groupHelp(["provider"])).not.toMatch(/\n {2}(on|off) /);
    expect(commandPaths()).toEqual(expect.arrayContaining(["provider on", "provider off", "mcp on"]));
    // A person's Composio link is verb first, as `provider add` is; the organization's switch is the workspace's.
    expect(groupHelp(["provider"])).toMatch(/\n {2}link {2,}Link your Composio/);
    expect(groupHelp(["provider"])).toMatch(/\n {2}unlink {2,}Unlink your Composio/);
    expect(groupHelp(["provider"])).toContain(`  $ ${CLI} provider link composio`);
    expect(commandPaths()).toEqual(
      expect.arrayContaining(["provider link composio", "provider unlink composio", "workspace composio"]),
    );
    expect(groupHelp(["workspace"])).toMatch(/\n {2}composio {2,}Let people use the accounts in their own Composio/);
    expect(groupHelp(["mcp"])).toContain(`  $ ${CLI} mcp on dataforseo`);
    // `mcp enable` and `mcp disable` are `mcp on` and `mcp off` for people who type them, and nothing shows them.
    const mcpGroup = mcpRoutes as unknown as { getRoutingTargetForInput(input: string): unknown };
    expect(mcpGroup.getRoutingTargetForInput("enable")).toBe(mcpGroup.getRoutingTargetForInput("on"));
    expect(mcpGroup.getRoutingTargetForInput("disable")).toBe(mcpGroup.getRoutingTargetForInput("off"));
    expect(mcpGroup.getRoutingTargetForInput("on")).not.toBe(mcpGroup.getRoutingTargetForInput("off"));
    expect(commandPaths()).toEqual(expect.arrayContaining(["mcp enable", "mcp disable"]));
    expect(groupHelp(["mcp"])).toMatch(/\n {2}on {2,}Turn an MCP app on/);
    expect(groupHelp(["mcp"])).not.toMatch(/enable|disable/);
    expect(groupHelp(["secret", "set"])).toBeNull();
    expect(groupHelp(["create"])).toBeNull();
  });

  it("runs dev typed bare, and shows its own flags and its token command under --help", async () => {
    expect(groupHelp(["dev"])).toBeNull();
    const help = groupHelp(["dev", "--help"])!;
    expect(help).toContain(`${CLI} dev [--port value]`);
    expect(help).toMatch(/\n {2}token +Print a dev identity token/);
    expect(commandPaths()).toEqual(expect.arrayContaining(["dev", "dev token"]));
    expect(commandPaths()).not.toContain("dev run");
    expect((await parse("dev", "token", "--role", "guest")).problems[0]).toMatchObject({
      code: "INVALID_VALUE",
    });
  });

  it("says under email what the Gateway's own sender is, and the command that sets it", () => {
    for (const args of [["email"], ["email", "--help"]]) {
      expect(groupHelp(args)).toContain(
        `.\n\nInvites, and apps that don't set their own senders, send as the Gateway's sender.\nSet it with: ${CLI} secret set EMAIL_FROM EMAIL_FROM_NAME\n\nUSAGE\n  ${CLI} email <command> [flags]\n\nCOMMANDS\n`,
      );
    }
  });

  it("says under events how a webhook is signed, with the four examples", () => {
    const help = groupHelp(["events"])!;
    expect(help).toContain(
      `.\n\nEach webhook is signed: X-EveryApp-Signature, HMAC-SHA256 over <t>.<body>; verify it with the snippet on /docs/events.\nEach command is one of the Gateway's own tools (everyapp_workspace_events*), run as you.\n\nUSAGE\n  ${CLI} events <command> [flags]\n\nCOMMANDS\n`,
    );
    for (const example of [
      "events add https://hooks.example.com/everyapp --events cap.*,member.*",
      "events add --email admins --events cap.*",
      "events test sub_…",
      "events deliveries --dead",
    ]) {
      expect(help).toContain(`  $ ${CLI} ${example}\n`);
    }
    expect(help).toMatch(
      /\n {2}add {2,}.*\n {2}list {2,}.*\n {2}remove {2,}.*\n {2}enable {2,}.*\n {2}disable {2,}.*\n {2}test {2,}.*\n {2}deliveries {2,}.*\n {2}redeliver {2,}.*\n {2}types {2,}/,
    );
  });

  it("names the tool with its version", () => {
    // The tests run from a checkout, which says its commit too.
    expect(versionLine()).toMatch(/^everyapp \d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?( \(checkout [0-9a-f]{8,}\))?\n$/);
  });
});
