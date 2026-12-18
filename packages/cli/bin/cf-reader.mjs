// One status report, one account, one read at a time. Use cf's own argument
// parsing, credentials and error rendering. Never load it in everyapp itself.
import { pathToFileURL } from "node:url";

if (!process.send) process.exit(1);
process.on("disconnect", () => process.exit(0));
const { runMain, CliExit } = await import(pathToFileURL(process.argv[2]));
if (typeof runMain !== "function") process.exit(1);

let busy = false;
process.on("message", async (args) => {
  if (busy || args[0] !== "workers" || !["deployments", "secrets"].includes(args[1]) ||
      args[2] !== "list" || args[3] !== "--worker") process.exit(1);
  busy = true;
  // stdout and stderr are independent pipes. Frame them together with the
  // exit code so the next request can never consume the previous reply.
  const writes = [process.stdout.write, process.stderr.write];
  let stdout = "", stderr = "", code = 0;
  process.stdout.write = (chunk) => { stdout += chunk; return true; };
  process.stderr.write = (chunk) => { stderr += chunk; return true; };
  try {
    await runMain(args);
    code = Number(process.exitCode ?? 0);
  } catch (error) {
    code = error instanceof CliExit ? error.code : 1;
  } finally {
    [process.stdout.write, process.stderr.write] = writes;
    busy = false;
  }
  process.send({ stdout, stderr, code });
});
