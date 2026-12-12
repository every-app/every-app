import { describe, expect, it } from "vitest";
import { FakeCf } from "@/lib/cf/fakeCf";
import { deleteCertificatePack, listCertificatePacks, packsToDelete } from "./certificates";

// The shapes Cloudflare lists in a zone with the gateway at its apex
// (everyapp.team, 2026-10-16): Universal SSL's active pack and its backup,
// the gateway's own Custom Domain pack, and one advanced pack per app.
const universal = {
  id: "universal",
  type: "universal",
  status: "active",
  hosts: ["example.com", "*.example.com"],
};
const universalBackup = {
  id: "universal-backup",
  type: "universal",
  status: "backup_issued",
  hosts: ["example.com", "*.example.com"],
};
const gateway = {
  id: "gateway",
  type: "advanced",
  status: "active",
  hosts: ["example.com", "*.example.com"],
};
const todo = {
  id: "todo",
  type: "advanced",
  status: "active",
  hosts: ["example.com", "todo.example.com", "*.todo.example.com"],
};
const chef = {
  id: "chef",
  type: "advanced",
  status: "active",
  hosts: ["example.com", "chef.example.com", "*.chef.example.com"],
};

function zoneWith(packs: object[]) {
  return new FakeCf().on(["ssl", "certificate-packs", "list"], (call) => ({
    stdout: JSON.stringify(call.args.includes("1") ? packs : []),
  }));
}

/** The ids of the packs to delete for todo.example.com, from the zone's listing. */
async function todoPacks(cf: FakeCf): Promise<string[]> {
  return packsToDelete(await listCertificatePacks(cf, "zone-1"), "todo.example.com").map((pack) => pack.id);
}

describe("packsToDelete", () => {
  it("chooses the app's pack [apex, host, *.host] when Universal SSL covers the apex", async () => {
    const cf = zoneWith([universal, universalBackup, todo, chef]);
    await expect(todoPacks(cf)).resolves.toEqual(["todo"]);
  });

  it("chooses the app's pack when the gateway's own pack covers the apex", async () => {
    const cf = zoneWith([gateway, todo]);
    await expect(todoPacks(cf)).resolves.toEqual(["todo"]);
  });

  it("keeps the app's pack when it is the only active one covering the apex", async () => {
    // Universal SSL's backup and a pack still on its way are no cover.
    const cf = zoneWith([
      universalBackup,
      { ...gateway, status: "pending_validation" },
      todo,
    ]);
    await expect(todoPacks(cf)).resolves.toEqual([]);
  });

  it("never lets two of the hostname's packs vouch for each other's apex", async () => {
    const cf = zoneWith([todo, { ...todo, id: "todo-again" }]);
    await expect(todoPacks(cf)).resolves.toEqual(["todo"]);
  });

  it("chooses all of the hostname's packs when something else covers the apex", async () => {
    const cf = zoneWith([universal, todo, { ...todo, id: "todo-again" }]);
    await expect(todoPacks(cf)).resolves.toEqual(["todo", "todo-again"]);
  });

  it("never chooses Universal SSL's packs, even one listing the hostname", async () => {
    const cf = zoneWith([
      gateway,
      { ...universal, hosts: ["example.com", "todo.example.com"] },
      universalBackup,
    ]);
    await expect(todoPacks(cf)).resolves.toEqual([]);
  });

  it("never chooses another app's pack, nor one listing another app's host that no other pack lists", async () => {
    const cf = zoneWith([
      universal,
      chef,
      {
        id: "shared",
        type: "advanced",
        status: "active",
        hosts: ["todo.example.com", "workout.example.com"],
      },
    ]);
    // Universal SSL's *.example.com answers for workout, but doesn't list it.
    await expect(todoPacks(cf)).resolves.toEqual([]);
  });

  it("never chooses a pack that covers the hostname only through a wildcard", async () => {
    const cf = zoneWith([universal, gateway]);
    await expect(todoPacks(cf)).resolves.toEqual([]);
  });

  it("still chooses a pack listing exactly the hostname", async () => {
    const cf = zoneWith([{ id: "own", hosts: ["TODO.example.com"] }]);
    await expect(todoPacks(cf)).resolves.toEqual(["own"]);
  });
});

describe("deleteCertificatePack", () => {
  it("deletes one pack, confirming cf's prompt", async () => {
    const cf = new FakeCf().on(["ssl", "certificate-packs", "delete"], { stdout: "{}" });
    await deleteCertificatePack(cf, "zone-1", "todo");
    expect(cf.calls.map((call) => call.args)).toEqual([
      ["ssl", "certificate-packs", "delete", "todo", "-z", "zone-1", "--force"],
    ]);
  });
});
