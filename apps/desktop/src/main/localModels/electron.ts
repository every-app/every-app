// The app's one LocalModels, with Electron's pieces: the speech engine in a utility process
// (out/main/localEngine.js), Electron's fetch (the Mac's proxies), models in userData/models and
// the Mac's languages. Call after the app is ready.

import { app, net, utilityProcess } from "electron";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { LocalModels, type EngineProcess } from "./index";

/** The transcribe-cpp package: outside the asar in the packaged app (electron-builder.config.cjs
 * `asarUnpack`), so it, koffi and the native library load from real files. */
export function transcribeCppDir(): string {
  const appPath = app.getAppPath();
  const dir = join(app.isPackaged ? appPath.replace(/\.asar$/, ".asar.unpacked") : appPath, "node_modules", "transcribe-cpp");
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

function engineVersion(dir: string, log: (line: string) => void): string {
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version: string }).version;
  } catch (error) {
    log(`local models: transcribe-cpp isn't in the app (${(error as Error).message}); no model can run`);
    return "0.0.0";
  }
}

export function createLocalModels(log: (line: string) => void): LocalModels {
  const dir = transcribeCppDir();
  const spawnEngine = ({ cpuOnly }: { cpuOnly: boolean }): EngineProcess => {
    const child = utilityProcess.fork(join(__dirname, "localEngine.js"), [], {
      serviceName: "Every App Speech Engine",
      stdio: "pipe",
      env: { ...process.env, EVERYAPP_TRANSCRIBE_CPP_DIR: dir, ...(cpuOnly ? { TRANSCRIBE_BACKENDS: "cpu" } : {}) },
    });
    // The native library's start-up lines (Metal, the CPU) go to stderr: a few are kept for the
    // log, never more, so nothing it prints later (it could be words) ends up in diagnostics.
    let kept = 0;
    child.stderr?.on("data", (data: Buffer) => {
      for (const line of data.toString("utf8").split("\n")) {
        if (line.trim() && kept++ < 20) log(`local engine: ${line.trim().slice(0, 200)}`);
      }
    });
    child.stdout?.resume();
    return {
      send: (message) => child.postMessage(message),
      onMessage: (listener) => child.on("message", listener),
      onExit: (listener) => child.on("exit", (code) => listener(code)),
      kill: () => void child.kill(),
    };
  };
  return new LocalModels({
    dir: join(app.getPath("userData"), "models"),
    engineVersion: engineVersion(dir, log),
    arch: process.arch,
    languages: app.getPreferredSystemLanguages(),
    fetch: (url, init) => net.fetch(url, { ...init, credentials: "omit" }),
    spawnEngine,
    log,
  });
}
