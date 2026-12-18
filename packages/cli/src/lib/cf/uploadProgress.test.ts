import { expect, it, vi } from "vitest";
import { createHumanSink, createNdjsonSink } from "@/lib/output/events";
import { uploadProgress } from "./uploadProgress";

it("recognizes only complete, bounded counts and retry lines from cf", () => {
  const lines: string[] = [];
  const progress = uploadProgress(createNdjsonSink((line) => lines.push(line)));
  for (const chunk of [
    "private content\nUploaded 2 of ", "8 assets\r\n", "Uploaded 9 of 8 assets\n",
    "Uploaded 4 of 8 assets secret\n", " ".repeat(500) + "Uploaded 5 of 8 assets\n",
    "Asset upload failed. Retrying... 1 of 5 attempts.\n",
    "Asset upload failed. Retrying... 1 of 5 attempts.\n",
  ]) progress.onOutput(chunk);
  progress.clear();
  expect(lines.join("")).not.toMatch(/private|secret/);
  expect(lines.map((line) => JSON.parse(line))).toContainEqual(
    expect.objectContaining({ step: "upload.files", status: "skip" }),
  );
  expect(lines.map((line) => JSON.parse(line)).filter((e) => e.type === "progress")).toEqual([
    expect.objectContaining({ message: "Uploading files · 2/8", data: { completed: 2, total: 8 } }),
    expect.objectContaining({ message: "Retrying file upload" }),
  ]);
});

it("ends a requested pause when it expires or the upload finishes", () => {
  vi.useFakeTimers();
  try {
    let text = "";
    const sink = createHumanSink({ terminal: true, write: (s) => { text += s; } });
    const frame = () => text.split("\r\x1b[2K").at(-1);
    sink.emit({ type: "step", step: "gateway.publish", status: "start", message: "Uploading (2 of 2)" });
    const progress = uploadProgress(sink);
    const wait = 'Received a "Retry-After" header from the Cloudflare API. Waiting 7 second(s) before retrying...\n';
    progress.onOutput("Uploaded 5 of 8 assets\n");
    expect(frame()).toContain("Uploading files · 5/8");
    progress.onOutput("Uploaded 8 of 8 assets\n");
    expect(frame()).toContain("Uploading (2 of 2)");
    progress.onOutput(wait);
    progress.onOutput("Asset upload failed. Retrying... 1 of 5 attempts.\n");
    vi.advanceTimersByTime(6000);
    expect(frame()).toContain("Waiting to retry");
    vi.advanceTimersByTime(1100);
    expect(frame()).toContain("Uploading (2 of 2)");
    progress.onOutput(wait);
    progress.clear();
    sink.emit({ type: "done" });
    const final = text;
    vi.advanceTimersByTime(8000);
    expect(text).toBe(final);
  } finally {
    vi.useRealTimers();
  }
});
