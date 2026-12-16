// Check the same archive the workflow hands to npm, without unpacking
// any files or printing their names.
import { execFileSync } from "node:child_process";

const archives = process.argv.slice(2);
if (archives.length !== 1) throw new Error("Expected one package archive");
const entries = execFileSync("tar", ["-tzf", archives[0]], { encoding: "utf8" }).split("\n");
if (!entries.some((name) => /^package\/dist\/.+[^/]$/.test(name))) {
  console.error("The package has no built files in dist/");
  process.exit(1);
}
if (entries.some((name) => /(^|\/)(\.dev\.vars|\.env|\.npmrc|everyapp-release\.tar\.gz)/.test(name))) {
  console.error("The package includes a local file");
  process.exit(1);
}
