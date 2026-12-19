// The library on this Mac, as main uses it: the file (library.ts), its /api/v1 for main's own
// calls (api.ts) and the loopback server the recorder posts to (server.ts). Electron-free.

import type { Fetch } from "../auth/oauth";
import { answer, libraryFetch, libraryRoutes, LIBRARY_URL } from "./api";
import { Library } from "./library";
import { RecorderServer } from "./server";

export { LIBRARY_URL } from "./api";

export class LocalLibrary {
  /** The name the app keeps this library's copy and leftovers under (not an address to open). */
  readonly appUrl = LIBRARY_URL;
  readonly fetch: Fetch;
  private readonly library: Library;
  private readonly recorder: RecorderServer;

  constructor(file: string, log: (line: string) => void = () => {}) {
    this.library = new Library(file, log);
    this.fetch = libraryFetch(this.library, log);
    const routes = libraryRoutes(this.library);
    this.recorder = new RecorderServer((method, path, query, body) => answer(routes, log, method, path, query, body), log);
  }

  /** The file found at the start was damaged: where it is kept now (a new, empty one is in use). */
  get setAside(): string | undefined {
    return this.library.setAside;
  }

  /** The token main's own calls carry (unchecked in process) and the recorder's posts must. */
  get token(): string {
    return this.recorder.token;
  }

  /** Where the recorder posts: `http://127.0.0.1:<port>`, once `start` has resolved. */
  get recorderUrl(): string | undefined {
    return this.recorder.url;
  }

  start(): Promise<string> {
    return this.recorder.start();
  }

  async close(): Promise<void> {
    await this.recorder.close();
    this.library.close();
  }
}
