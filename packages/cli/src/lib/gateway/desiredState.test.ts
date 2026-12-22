import { expect, it } from "vitest";
import { FakeCf } from "@/lib/cf/fakeCf";
import { WORKER_LIST_LIMIT } from "@/lib/cf/workers";
import { workerExistence } from "./desiredState";

const page = (names: string[]) => ({ stdout: JSON.stringify(names.map((name) => ({ id: name, name }))) });
const asked = (cf: FakeCf) => cf.calls.map((call) => call.args.slice(0, 5).join(" "));
const NOT_FOUND = { exitCode: 1, stderr: "┌ Error\n│ This Worker does not exist on your account. [code: 10007]\n└\n" };

it("lists the account's Workers once, only when asked about one, deployed yet or not", async () => {
  const cf = new FakeCf().on(["workers", "list"], page(["a", "b", "never-deployed"]));
  const exists = workerExistence(cf);
  expect(cf.calls).toEqual([]);
  await expect(Promise.all(["a", "b", "never-deployed", "a"].map(exists))).resolves.toEqual([true, true, true, true]);
  expect(asked(cf)).toEqual(["workers list --per-page 100 --page"]);
});

it("asks for a Worker the listing lacks by name, once, before it counts as missing", async () => {
  const cf = new FakeCf()
    .on(["workers", "list"], page(["a"]))
    .on(["workers", "deployments", "list", "--worker", "just-deployed"], { stdout: '{"deployments":[]}' })
    .on(["workers", "deployments", "list"], NOT_FOUND);
  const exists = workerExistence(cf);
  await expect(exists("just-deployed")).resolves.toBe(true);
  await expect(exists("gone")).resolves.toBe(false);
  await expect(exists("gone")).resolves.toBe(false);
  expect(asked(cf)).toHaveLength(3);
});

it("asks by name past the longest listing it reads", async () => {
  const full = Array.from({ length: 100 }, (_, i) => `worker-${i}`);
  const cf = new FakeCf()
    .on(["workers", "list"], page(full))
    .on(["workers", "deployments", "list"], { stdout: '{"deployments":[]}' });
  await expect(workerExistence(cf)("beyond")).resolves.toBe(true);
  expect(cf.calls).toHaveLength(WORKER_LIST_LIMIT / 100 + 1);
});

it("asks for each by name when the login can't list Workers, and says what stops that", async () => {
  const denied = { exitCode: 1, stderr: "┌ Error\n│ Authentication error [code: 10000]\n└\n" };
  const cf = new FakeCf()
    .on(["workers", "list"], denied)
    .on(["workers", "deployments", "list", "--worker", "a"], { stdout: '{"deployments":[]}' })
    .on(["workers", "deployments", "list"], denied);
  const exists = workerExistence(cf);
  await expect(exists("a")).resolves.toBe(true);
  await expect(exists("b")).rejects.toMatchObject({ kind: "auth" });
  expect(asked(cf).filter((call) => call.startsWith("workers list"))).toHaveLength(1);
});
