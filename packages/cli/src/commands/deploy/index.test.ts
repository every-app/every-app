import { afterEach, describe, expect, it, vi } from "vitest";
import { loadEveryAppManifest } from "@/lib/manifest";
import { asCommand } from "@/lib/output/command";
import { confirmAtTerminal } from "@/lib/output/prompt";
import { deploy } from "./index";

vi.mock("@/lib/output/run", () => ({
  runCommand: (_flags: unknown, body: () => Promise<void>) => body(),
}));
vi.mock("@/lib/output/prompt", async (original) => ({
  ...(await original<typeof import("@/lib/output/prompt")>()),
  confirmAtTerminal: vi.fn(),
}));
// Importing the manifest is the first opportunity to execute project code.
vi.mock("@/lib/manifest", () => ({ loadEveryAppManifest: vi.fn() }));
vi.mock("./deployApp", () => ({ deployApp: vi.fn() }));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function terminal(tty: boolean) {
  vi.stubEnv("CI", undefined);
  vi.spyOn(process, "stdin", "get").mockReturnValue({ isTTY: tty } as typeof process.stdin);
  vi.spyOn(process, "stderr", "get").mockReturnValue({ isTTY: tty } as typeof process.stderr);
}

describe("source deploy trust", () => {
  it.each(["json", "CI", "pipe"])("stops before loading the manifest under %s, even with --yes", async (mode) => {
    terminal(mode !== "pipe");
    if (mode === "CI") vi.stubEnv("CI", "1");
    const json = mode === "json";
    const args = ["deploy", "--gateway", "example.com", "--yes", ...(json ? ["--json"] : [])];
    await expect(asCommand(args, () => deploy({ gateway: "example.com", yes: true, json }))).rejects.toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      message: expect.stringContaining("everyapp install <repository-url>"),
      authorize: true,
      rerun: `pnpm everyapp ${args.join(" ")} --trusted-project`,
      data: { cwd: process.cwd() },
    });
    expect(confirmAtTerminal).not.toHaveBeenCalled();
    expect(loadEveryAppManifest).not.toHaveBeenCalled();
  });

  it("offers a release and cancels on No even with --yes", async () => {
    terminal(true);
    vi.mocked(confirmAtTerminal).mockResolvedValue(false);
    await expect(deploy({ yes: true })).rejects.toMatchObject({ code: "CANCELLED" });
    expect(confirmAtTerminal).toHaveBeenCalledWith(
      expect.stringContaining("trust this project"),
      expect.arrayContaining([expect.stringContaining("everyapp install"), expect.stringContaining(process.cwd())]),
    );
    expect(loadEveryAppManifest).not.toHaveBeenCalled();
  });

  it("waits for consent and asks again on the next invocation", async () => {
    terminal(true);
    vi.mocked(confirmAtTerminal).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.mocked(loadEveryAppManifest).mockRejectedValue(new Error("manifest loaded"));
    await expect(deploy({})).rejects.toThrow("manifest loaded");
    await expect(deploy({})).rejects.toMatchObject({ code: "CANCELLED" });
    expect(confirmAtTerminal).toHaveBeenCalledBefore(vi.mocked(loadEveryAppManifest));
    expect(loadEveryAppManifest).toHaveBeenCalledOnce();
  });

  it("allows an explicitly trusted project in automation", async () => {
    vi.mocked(loadEveryAppManifest).mockRejectedValue(new Error("manifest loaded"));
    await expect(deploy({ json: true, "trusted-project": true })).rejects.toThrow("manifest loaded");
    expect(confirmAtTerminal).not.toHaveBeenCalled();
  });
});
