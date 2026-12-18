#!/usr/bin/env node
// Runs the speech engine's process (out/main/localEngine.js, built by `pnpm build`) under plain
// Node, the way the app runs it as a utility process: loads one model, transcribes WAV files, and
// prints the text, where it ran (Metal or CPU) and how long it took. A check of the engine and a
// model on this machine without the app.
//
//   pnpm build
//   node scripts/local-engine-check.mjs <model.gguf> <audio.wav>... [--cpu] [--language en]
//
// The WAV files must be 16 kHz mono 16-bit (`afconvert -f WAVE -d LEI16@16000 -c 1 in.m4a out.wav`
// on a Mac). A downloaded model is in ~/Library/Application Support/<app>/models/<id>/<revision>/.

import { fork } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const cpuOnly = args.includes("--cpu");
const languageAt = args.indexOf("--language");
const language = languageAt >= 0 ? args[languageAt + 1] : undefined;
const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--language");
const [model, ...wavs] = files;
if (!model || wavs.length === 0) {
  console.error("Usage: node scripts/local-engine-check.mjs <model.gguf> <audio.wav>... [--cpu] [--language en]");
  process.exit(2);
}

/** 16 kHz mono 16-bit PCM WAV → float32. */
function readWav(path) {
  const b = readFileSync(path);
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WAVE") throw new Error(`${path} isn't a WAV file.`);
  let at = 12;
  let format;
  while (at + 8 <= b.length) {
    const id = b.toString("ascii", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === "fmt ") format = { channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (id === "data") {
      if (!format || format.channels !== 1 || format.rate !== 16000 || format.bits !== 16) throw new Error(`${path} must be 16 kHz mono 16-bit.`);
      const n = Math.floor(Math.min(size, b.length - at - 8) / 2);
      return Float32Array.from({ length: n }, (_, i) => b.readInt16LE(at + 8 + i * 2) / 32768);
    }
    at += 8 + size + (size % 2);
  }
  throw new Error(`${path} has no audio.`);
}

const child = fork(join(desktop, "out", "main", "localEngine.js"), [], {
  serialization: "advanced",
  env: { ...process.env, EVERYAPP_TRANSCRIBE_CPP_DIR: realpathSync(join(desktop, "node_modules", "transcribe-cpp")), ...(cpuOnly ? { TRANSCRIBE_BACKENDS: "cpu" } : {}) },
});
const waiting = new Map();
let nextId = 1;
const request = (message) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    child.send({ ...message, id });
  });
const started = new Promise((resolve) => {
  child.on("message", (m) => {
    if (m.type === "started") return resolve(m.version);
    if (m.type === "log") return console.error(`  engine: ${m.message}`);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.type === "error") w.reject(new Error(`${m.kind ?? "Error"}: ${m.message}`));
    else w.resolve(m);
  });
});
child.on("exit", (code) => {
  for (const w of waiting.values()) w.reject(new Error(`The engine exited (${code}).`));
});

try {
  console.log(`transcribe.cpp ${await started}`);
  const loaded = await request({ type: "load", path: model, cpuOnly });
  console.log(`loaded on ${loaded.backend} in ${loaded.ms} ms`);
  for (const wav of wavs) {
    const pcm = readWav(wav);
    const result = await request({ type: "transcribe", pcm, ...(language ? { language } : {}) });
    const seconds = pcm.length / 16000;
    console.log(`\n${wav}: ${seconds.toFixed(1)} s of audio in ${result.ms} ms (${(seconds / (result.ms / 1000)).toFixed(0)}× real time)${result.language ? `, ${result.language}` : ""}`);
    console.log(result.text || "(nothing)");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  child.kill("SIGKILL");
}
