import { stripVTControlCharacters } from "node:util";

const HIDDEN = "[redacted]";
const CREDENTIAL_SUFFIX = /(?:token|secrets?|password|passwd|(?:api|private|access|secret|auth|[_-])[_-]?key|auth|authorization|cookie|database_url|postgres_url)/;
const CREDENTIAL = new RegExp(`${CREDENTIAL_SUFFIX.source}$`, "i");
// Keep the field name. Drop the value through the end of the line, including
// any continuation lines in cf's box. It can be quoted, JSON, or plain text.
const ASSIGNMENT = new RegExp(
  String.raw`(\b[\w.-]{0,100}${CREDENTIAL_SUFFIX.source}["']?[ \t]*[:=][ \t]*)` +
    String.raw`[^\r\n]*(?:\r?\n[ \t]*│[^\r\n]*)*`,
  "gi",
);

/**
 * Only for child diagnostics. Successful JSON, object bytes and login prompts
 * are data. Don't filter them, or change what the child actually receives.
 */
export function diagnosticRedactor(
  env: NodeJS.ProcessEnv,
  files: Record<string, string | object> = {},
) {
  const values = new Set<string>();
  function add(value: string) {
    if (!value) return;
    // A child may quote a JSON body or print only one line of a PEM.
    values.add(value);
    values.add(encodeURIComponent(value.toWellFormed()));
    values.add(JSON.stringify(value).slice(1, -1));
    for (const line of value.split(/[\r\n]/)) {
      if (line) values.add(line);
    }
  }
  for (const [key, value] of Object.entries(env)) {
    if (value && CREDENTIAL.test(key)) add(value);
  }

  // A deploy's keys are arbitrary binding names. The other request bodies
  // include Worker secret text, Secrets Store values and Hyperdrive passwords.
  function collect(value: unknown, sensitive: boolean) {
    if (typeof value === "string") {
      if (sensitive) add(value);
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        // Only a flat deploy map has arbitrary secret names. Keep the
        // names and types in a bulk edit available to diagnose a refusal.
        const secret =
          (sensitive && typeof child === "string") ||
          CREDENTIAL.test(key) ||
          /^(text|value|params|sql)$/.test(key);
        collect(child, secret);
      }
    }
  }
  for (const [name, body] of Object.entries(files)) {
    if (typeof body === "string") {
      add(body);
      try {
        collect(JSON.parse(body), true);
      } catch {
        // A plain text file.
      }
    } else {
      collect(body, name === "secrets.json");
    }
  }

  // Replace longer values first, so a shorter prefix can't leave a suffix.
  const compact = (value: string) => value.replace(/[\s│]+/g, "");
  const secrets = [...values]
    .sort((a, b) => b.length - a.length)
    .map((value) => ({ value, joined: compact(value) }));
  return (text: string): string => {
    if (!text) return text;
    // A terminal escape can split a value or contain a link with credentials.
    let safe = stripVTControlCharacters(text);
    let joined: string | undefined;
    for (const { value: secret, joined: needle } of secrets) {
      const before = safe;
      // Short settings ("1", "x") also occur inside words and API codes.
      if (secret.length < 4 && /^\w+$/.test(secret)) {
        safe = safe.replace(new RegExp(`\\b${secret}\\b`, "g"), HIDDEN);
      } else {
        safe = safe.replaceAll(secret, HIDDEN);
      }
      // cf wraps values in a box and the parsed message rejoins them with
      // spaces. Check before masking a shorter prefix could hide a match.
      if (before !== safe) joined = undefined;
      if (needle.length >= 4 && !/[\r\n]/.test(secret) && (joined ??= compact(safe)).includes(needle)) {
        return safe.endsWith("\n") ? HIDDEN + "\n" : HIDDEN;
      }
    }
    // cf also has credentials of its own, outside the child's environment.
    return safe
      .replace(/\b(?:epat_|cfat_|cfut_|ghp_|github_pat_|sk_(?:live|test)_|sk-)[\w-]{12,}/g, HIDDEN)
      .replace(/\b(Bearer|Basic)(?:[ \t]+|\r?\n[ \t]*│[ \t]*)[^\s"',]+/gi, "$1 [redacted]")
      .replace(ASSIGNMENT, "$1[redacted]")
      .replace(/(\b[\w+.-]{1,32}:\/\/)[^\s/]+@/g, "$1[redacted]@");
  };
}

/** Buffer each decoded stream separately until a line or cf error box is complete. */
export function diagnosticLines(redact: (text: string) => string, write: (text: string) => void) {
  let pending = "";
  let discardUntil = "";
  return {
    push(chunk: string) {
      if (discardUntil) {
        const end = chunk.indexOf(discardUntil);
        if (end < 0) return;
        chunk = chunk.slice(end + 1);
        discardUntil = "";
      }
      const text = pending + chunk;
      let end = text.lastIndexOf("\n") + 1;
      const box = text.lastIndexOf("┌", end - 1);
      const inBox = box >= 0 && box > text.lastIndexOf("└", end - 1);
      if (inBox) end = box;
      if (end) write(redact(text.slice(0, end)));
      pending = text.slice(end);
      // A missing newline or box border mustn't buffer an entire build.
      if (pending.length > 64 * 1024) {
        write(HIDDEN + "\n");
        pending = "";
        discardUntil = inBox ? "└" : "\n";
      }
    },
    end() {
      if (pending) write(redact(pending));
      pending = "";
    },
  };
}
