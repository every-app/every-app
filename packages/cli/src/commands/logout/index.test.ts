import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import { FakeCf } from "@/lib/cf/fakeCf";
import { CLI } from "@/lib/output/command";
import { createHumanSink, createNdjsonSink } from "@/lib/output/events";
import { logOutOfCloudflare, runLogout, signOutOfGatewayAndSay } from "./index";

const LOGGED_OUT = JSON.stringify({ authenticated: false });
const LOGGED_IN = JSON.stringify({
  authenticated: true,
  email: "ben@example.com",
  accounts: [{ id: "acct-1", name: "Ben Senescu" }],
});
const GATEWAY = "https://apps.example.com";

/** A person's screen: stdout, without colors. */
function screen() {
  let text = "";
  const out = createHumanSink({ write: (chunk) => (text += chunk), writeProblem: (chunk) => (text += chunk) });
  return { out, text: () => stripVTControlCharacters(text) };
}

/** What `--json` prints, parsed. */
function json() {
  const lines: Array<Record<string, unknown>> = [];
  return { out: createNdjsonSink((line) => lines.push(JSON.parse(line))), lines };
}

/** cf with a stored login that `cf auth logout` removes. */
function loggedInCf() {
  let loggedIn = true;
  return new FakeCf()
    .on(["auth", "whoami"], () => ({ stdout: loggedIn ? LOGGED_IN : LOGGED_OUT }))
    .on(["auth", "logout"], () => ((loggedIn = false), { stderr: "Successfully logged out.\n" }));
}

const none = () => [];

describe("everyapp logout", () => {
  it("logs out of Cloudflare with the pinned cf, on the account plane", async () => {
    const cf = loggedInCf();
    const { out, text } = screen();

    await logOutOfCloudflare({ out, cf, env: {}, gateways: none });

    expect(text()).toBe("✓ Logged out of Cloudflare\n");
    expect(cf.calls.map((call) => [call.args.join(" "), call.plane, call.mode])).toEqual([
      ["auth whoami", "account", "json"],
      ["auth logout", "account", "text"],
      ["auth whoami", "account", "json"],
    ]);
    expect(out.exitCode).toBe(0);
  });

  it("says so when nobody was logged in, and exits 0", async () => {
    const cf = new FakeCf().on(["auth", "whoami"], { stdout: LOGGED_OUT });
    const { out, text } = screen();

    await logOutOfCloudflare({ out, cf, env: {}, gateways: none });

    expect(text()).toBe("Already logged out of Cloudflare\n");
    // cf's logout still runs: it removes a stored login Cloudflare no longer accepts.
    expect(cf.calls.map((call) => call.args.join(" "))).toEqual(["auth whoami", "auth logout"]);
    expect(out.exitCode).toBe(0);
  });

  it("removes the stored login behind CLOUDFLARE_API_TOKEN, and says the token still works", async () => {
    const cf = loggedInCf();
    const { out, text } = screen();

    await logOutOfCloudflare({ out, cf, env: { CLOUDFLARE_API_TOKEN: "token", SHELL: "/bin/zsh" }, gateways: none });

    expect(text()).toBe(
      [
        "✓ Logged out of Cloudflare",
        "",
        "CLOUDFLARE_API_TOKEN is still set: commands in this shell keep working with it.",
        "Clear it:  unset CLOUDFLARE_API_TOKEN",
        "",
      ].join("\n"),
    );
    // cf prefers either token var and would leave the stored login alone: every call runs without them.
    for (const call of cf.calls) {
      expect(Object.entries(call.env)).toEqual([
        ["CLOUDFLARE_API_TOKEN", undefined],
        ["CF_API_TOKEN", undefined],
      ]);
    }
  });

  it("handles legacy CF_API_TOKEN and warns when both token variables are set", async () => {
    const cf = loggedInCf();
    const { out, text } = screen();

    await logOutOfCloudflare({ out, cf, env: { CF_API_TOKEN: "legacy", SHELL: "/bin/zsh" }, gateways: none });

    expect(text()).toBe(
      [
        "✓ Logged out of Cloudflare",
        "",
        "CF_API_TOKEN is still set: commands in this shell keep working with it.",
        "Clear it:  unset CF_API_TOKEN",
        "",
      ].join("\n"),
    );
    for (const call of cf.calls) {
      expect(Object.entries(call.env)).toEqual([
        ["CLOUDFLARE_API_TOKEN", undefined],
        ["CF_API_TOKEN", undefined],
      ]);
    }

    const both = screen();
    await logOutOfCloudflare({
      out: both.out,
      cf: loggedInCf(),
      env: { CLOUDFLARE_API_TOKEN: "token", CF_API_TOKEN: "legacy", SHELL: "/bin/bash" },
      gateways: none,
      platform: "linux",
    });
    expect(both.text()).toBe(
      [
        "✓ Logged out of Cloudflare",
        "",
        "CLOUDFLARE_API_TOKEN and CF_API_TOKEN are still set: commands in this shell keep working with them.",
        "Clear them:  unset CLOUDFLARE_API_TOKEN CF_API_TOKEN",
        "",
      ].join("\n"),
    );

    const win = json();
    await logOutOfCloudflare({
      out: win.out,
      cf: loggedInCf(),
      env: { CLOUDFLARE_API_TOKEN: "token", CF_API_TOKEN: "legacy" },
      gateways: none,
      platform: "win32",
    });
    expect(win.lines[0]!["data"]).toMatchObject({
      token: true,
      clearToken: "Remove-Item Env:CLOUDFLARE_API_TOKEN, Env:CF_API_TOKEN",
    });
  });

  it("refuses to run cf auth logout when a named Cloudflare profile is active", async () => {
    // Active via CLOUDFLARE_AUTH_PROFILE env var: stops before touching cf at all.
    const envCf = loggedInCf();
    const { out: envOut } = screen();
    await expect(
      logOutOfCloudflare({
        out: envOut,
        cf: envCf,
        env: { CLOUDFLARE_AUTH_PROFILE: "work", SHELL: "/opt/homebrew/bin/fish" },
        gateways: none,
        platform: "darwin",
      }),
    ).rejects.toMatchObject({
      code: "CLOUDFLARE_NAMED_PROFILE",
      fix: expect.stringContaining("set -e CLOUDFLARE_AUTH_PROFILE"),
      data: { profile: "work", source: "CLOUDFLARE_AUTH_PROFILE" },
    });
    expect(envCf.calls).toEqual([]);

    // Active via directory binding reported by whoami (even when logged out): never runs auth logout.
    const dirCf = new FakeCf().on(["auth", "whoami"], {
      stdout: JSON.stringify({
        authenticated: false,
        profile: { name: "staging", source: "directory", overridden: false },
      }),
    });
    const { out: dirOut } = screen();
    await expect(logOutOfCloudflare({ out: dirOut, cf: dirCf, env: {}, gateways: none })).rejects.toMatchObject({
      code: "CLOUDFLARE_NAMED_PROFILE",
      fix: expect.stringContaining("cf auth delete staging"),
      data: { profile: "staging", source: "directory" },
    });
    expect(dirCf.calls.map((call) => call.args.join(" "))).toEqual(["auth whoami"]);

    // Explicitly selecting the default profile still logs out normally.
    const defaultCf = loggedInCf();
    const { out: defaultOut, text } = screen();
    await logOutOfCloudflare({
      out: defaultOut,
      cf: defaultCf,
      env: { CLOUDFLARE_AUTH_PROFILE: "default" },
      gateways: none,
    });
    expect(text()).toBe("✓ Logged out of Cloudflare\n");
  });

  it("gives the token's clearing command in the person's shell", async () => {
    const said = async (env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => {
      const { out, lines } = json();
      await logOutOfCloudflare({
        out,
        cf: new FakeCf().on(["auth", "whoami"], { stdout: LOGGED_OUT }),
        env: { CLOUDFLARE_API_TOKEN: "token", ...env },
        gateways: none,
        platform,
      });
      return (lines[0]!["data"] as Record<string, unknown>)["clearToken"];
    };

    expect(await said({ SHELL: "/opt/homebrew/bin/fish" }, "darwin")).toBe("set -e CLOUDFLARE_API_TOKEN");
    expect(await said({ SHELL: "/bin/bash" }, "linux")).toBe("unset CLOUDFLARE_API_TOKEN");
    expect(await said({}, "win32")).toBe("Remove-Item Env:CLOUDFLARE_API_TOKEN");
  });

  it("lists the Gateways still signed in to, with the command for each, and signs out of none", async () => {
    const { out, text } = screen();

    await logOutOfCloudflare({
      out,
      cf: loggedInCf(),
      env: {},
      gateways: () => [GATEWAY, "https://team.example.com"],
    });

    expect(text()).toBe(
      [
        "✓ Logged out of Cloudflare",
        "",
        "Still signed in to 2 Gateways. Sign out of each:",
        `  ${CLI} logout --gateway ${GATEWAY}`,
        `  ${CLI} logout --gateway https://team.example.com`,
        "",
      ].join("\n"),
    );
  });

  it("answers --json with one done event: what was logged out and what is left", async () => {
    const { out, lines } = json();

    await logOutOfCloudflare({ out, cf: loggedInCf(), env: { CLOUDFLARE_API_TOKEN: "token" }, gateways: () => [GATEWAY], platform: "linux" });

    expect(lines).toHaveLength(1);
    expect(lines).toMatchObject([
      {
        type: "done",
        message: [
          "Logged out of Cloudflare (ben@example.com).",
          "CLOUDFLARE_API_TOKEN is still set, and commands keep working with it. Clear it: unset CLOUDFLARE_API_TOKEN",
          `Still signed in to ${GATEWAY}. Sign out: ${CLI} logout --gateway ${GATEWAY}`,
        ].join("\n"),
        data: {
          loggedOut: true,
          email: "ben@example.com",
          token: true,
          clearToken: "unset CLOUDFLARE_API_TOKEN",
          gateways: [{ gateway: GATEWAY, signOut: `${CLI} logout --gateway ${GATEWAY}` }],
        },
      },
    ]);
  });

  it("fails when cf's logout left the login there", async () => {
    const cf = new FakeCf().on(["auth", "whoami"], { stdout: LOGGED_IN });
    const { out } = screen();

    await expect(logOutOfCloudflare({ out, cf, env: {}, gateways: none })).rejects.toMatchObject({
      code: "CLOUDFLARE_LOGOUT_FAILED",
      rerun: `${CLI} logout`,
    });
  });
});

describe("everyapp logout --gateway <url>", () => {
  it("signs out of the Gateway", async () => {
    const { out, text } = screen();
    await signOutOfGatewayAndSay(out, GATEWAY, async () => ({ revoked: true }));
    expect(text()).toBe(`✓ Signed out of ${GATEWAY}\n`);

    const { out: scripted, lines } = json();
    await signOutOfGatewayAndSay(scripted, GATEWAY, async () => ({ revoked: true }));
    expect(lines).toHaveLength(1);
    expect(lines).toMatchObject([
      { type: "done", message: `Signed out of ${GATEWAY}.`, data: { gateway: GATEWAY, signedIn: false, revoked: true } },
    ]);
  });

  it("says where to revoke a sign-in it could only forget here", async () => {
    const { out, text } = screen();
    await signOutOfGatewayAndSay(out, GATEWAY, async () => ({ revoked: false }));
    expect(text()).toBe(`✓ Signed out of ${GATEWAY}\n\nRevoke it there too  Settings → Agents\n`);
  });

  it("says so when this machine wasn't signed in, and exits 0", async () => {
    const { out, text } = screen();
    await signOutOfGatewayAndSay(out, GATEWAY, async () => null);
    expect(text()).toBe(`Not signed in to ${GATEWAY}\n`);
    expect(out.exitCode).toBe(0);
  });

  it("rejects an empty --gateway value instead of falling through to Cloudflare logout", async () => {
    const cf = loggedInCf();
    const { out } = screen();

    await expect(
      runLogout({ gateway: "" }, out, { cloudflare: { cf, env: {}, gateways: none } }),
    ).rejects.toMatchObject({ code: "INVALID_GATEWAY_URL" });
    await expect(
      runLogout({ gateway: "   " }, out, { cloudflare: { cf, env: {}, gateways: none } }),
    ).rejects.toMatchObject({ code: "INVALID_GATEWAY_URL" });
    expect(cf.calls).toEqual([]);
  });
});
