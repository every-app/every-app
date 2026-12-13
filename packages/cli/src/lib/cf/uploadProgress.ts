import { stripVTControlCharacters } from "node:util";
import type { EventSink } from "@/lib/output/events";

/**
 * Only recognize whole, known lines from the CLI's pinned cf. Its output
 * can include local paths and secrets. Never forward a line or a fragment.
 */
export function uploadProgress(out: EventSink) {
  let buffer = "";
  let discard = false;
  let step: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clear(status: "ok" | "skip" | "fail" = step === "upload.files" ? "skip" : "ok") {
    clearTimeout(timer);
    timer = undefined;
    if (step) out.emit({ type: "step", step, status });
    step = undefined;
  }

  function line(text: string) {
    const files = /^Uploaded (\d{1,7}) of (\d{1,7}) assets?$/.exec(text);
    if (files) {
      const completed = Number(files[1]);
      const total = Number(files[2]);
      if (!total || completed > total) return;
      if (step !== "upload.files") clear();
      step = "upload.files";
      out.emit({ type: "progress", step, message: `Uploading files · ${completed}/${total}`, data: { completed, total } });
      if (completed === total) clear("ok");
      return;
    }

    const wait = /^Received a "Retry-After" header from the Cloudflare API\. Waiting (\d{1,6}) second\(s\) before retrying\.\.\.$/.exec(text);
    if (wait && Number(wait[1]) > 0) {
      clear("skip");
      const seconds = Number(wait[1]);
      step = "upload.retry";
      out.emit({ type: "progress", step, message: "Waiting to retry the upload", data: { seconds } });
      timer = setTimeout(clear, seconds * 1000);
      timer.unref();
    } else if (/^Asset upload failed\. Retrying\.\.\. [1-5] of 5 attempts\.$/.test(text)) {
      // cf can repeat this line and also prints it right after Retry-After.
      // Keep the explicit wait on screen until the pause ends.
      if (step === "upload.retry") return;
      clear("skip");
      step = "upload.retry";
      out.emit({ type: "progress", step, message: "Retrying file upload" });
    }
  }

  return {
    onOutput(chunk: string) {
      for (const ch of chunk) {
        if (ch === "\n" || ch === "\r") {
          if (!discard && buffer) line(stripVTControlCharacters(buffer).trim());
          buffer = "";
          discard = false;
        } else if (buffer.length >= 384) {
          discard = true;
        } else {
          buffer += ch;
        }
      }
    },
    clear,
  };
}
