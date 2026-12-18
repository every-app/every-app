/**
 * How a person runs everyapp, for the commands it suggests: `pnpm
 * everyapp` (or `npx`, `yarn`) when a package manager started it — the
 * checkout's and an app's devDependency, run as `pnpm everyapp` or through
 * a script — and plain `everyapp` when it was run directly (installed or
 * linked globally). Package managers set npm_config_user_agent for what
 * they run; nothing else does.
 */
export function invocation(env: NodeJS.ProcessEnv = process.env): string {
  const agent = env["npm_config_user_agent"]?.split("/")[0];
  return agent ? (RUNNERS[agent] ?? "everyapp") : "everyapp";
}

const RUNNERS: Readonly<Record<string, string>> = {
  pnpm: "pnpm everyapp",
  npm: "npx everyapp",
  yarn: "yarn everyapp",
};

/** The invocation every suggested command starts with (`data.rerun`, `data.next`, messages). */
export const CLI = invocation();

/**
 * This run's command, to run again: its arguments as given (`--json`
 * included when this run had it, so an agent runs it as it is), and with
 * `flags` it doesn't have yet. A `terminal` rerun is one only a person at a
 * terminal can do (every `needsTerminal`): it leaves `--json` out, since
 * with it the run would stop at the same place again.
 */
export function thisCommand(
  flags: readonly string[] = [],
  {
    terminal = false,
    argv = commandArgs(),
  }: { terminal?: boolean; argv?: readonly string[] } = {},
): string {
  const args = terminal ? argv.filter((arg) => arg !== "--json") : [...argv];
  for (const flag of flags) {
    if (!args.includes(flag)) args.push(flag);
  }
  return [CLI, ...args.map(quote)].join(" ");
}

// An offered update or a safer retry (db query reads SQL again from stdin).
let runningArgv: readonly string[] | null = null;

/** Use the same retry arguments even when correcting one of the flags. */
export function commandArgs(): readonly string[] {
  return runningArgv ?? process.argv.slice(2);
}

/**
 * Run `body` as the command `argv` (`["update", "--gateway", url]`), so
 * what it suggests running again (`thisCommand`) is that command and not
 * the one the person typed.
 */
export async function asCommand<T>(argv: readonly string[], body: () => Promise<T>): Promise<T> {
  const before = runningArgv;
  runningArgv = argv;
  try {
    return await body();
  } finally {
    runningArgv = before;
  }
}

/** This run's command without `flags` and their values (`--gateway x`, `--gateway=x`), if they have one. */
export function thisCommandWithout(
  flags: string | readonly string[],
  argv: readonly string[] = commandArgs(),
): string {
  const without = typeof flags === "string" ? [flags] : flags;
  const args: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    // A flag after it isn't its value (db restore's --gateway takes none).
    if (without.includes(arg)) {
      if (!argv[i + 1]?.startsWith("-")) i++;
    }
    else if (!without.some((flag) => arg.startsWith(`${flag}=`))) args.push(arg);
  }
  return thisCommand([], { argv: args });
}

/** An argument as a POSIX shell reads it back. */
function quote(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}
