// Workflow-safe shared primitives (no `node:*` imports; deterministic in Temporal's workflow sandbox).

/** UTF-8 byte length of a string without requiring Node's `Buffer`. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Largest prefix length in `[0, Math.min(text.length, maxLength)]` satisfying `fits(cutoff)`
 * without splitting a UTF-16 surrogate pair.
 */
export function fitStringPrefix(text: string, maxLength: number, fits: (cutoff: number) => boolean): number {
  let low = 0;
  let high = Math.min(text.length, maxLength);
  const safe = (end: number) => (end > 0 && /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(safe(mid))) low = mid;
    else high = mid - 1;
  }
  return safe(low);
}

/** Unwraps nested `.cause` errors to return the deepest non-empty message. */
export function rootMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  return cause !== undefined ? rootMessage(cause) : error.message;
}

/** Deterministic JSON serialization with code-unit sorted object keys (omits `undefined` entries). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => (item === undefined ? "null" : canonicalJson(item))).join(",")}]`;
  return `{${Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(",")}}`;
}

export function expectObjectRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

export function expectOnlyKnownKeys(record: Record<string, unknown>, knownKeys: readonly string[], message: string): void {
  const known = new Set(knownKeys);
  for (const key of Object.keys(record)) {
    if (!known.has(key)) throw new Error(`${message} Unknown key "${key}".`);
  }
}

export const CLIENT_TOOL_CLAIM_HEX = /^[a-f0-9]{64}$/;

/** Generates one 32-byte lowercase hex secret per client instance and interaction. */
export function createToolClaim(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Validates that a client-tool payload carries exactly one of `output` or a non-empty string `error`. */
export function clientToolResultKind(value: { output?: unknown; error?: unknown }): "output" | "error" | undefined {
  const hasOutput = Object.hasOwn(value, "output");
  const hasError = Object.hasOwn(value, "error");
  if (hasOutput === hasError) return undefined;
  if (hasError && (typeof value.error !== "string" || !value.error.trim())) return undefined;
  return hasOutput ? "output" : "error";
}

export const EPHEMERAL_CONTEXT_MAX_ITEMS = 32;
export const EPHEMERAL_CONTEXT_MAX_BYTES = 64 * 1024;

export function validateEphemeralContext(value: unknown): string | undefined {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    return "The `ephemeralContext` of a message must be a list of strings.";
  }
  if (value.length > EPHEMERAL_CONTEXT_MAX_ITEMS) {
    return `The \`ephemeralContext\` of a message accepts at most ${EPHEMERAL_CONTEXT_MAX_ITEMS} entries.`;
  }
  let bytes = 0;
  for (const entry of value) {
    bytes += utf8Length(entry);
    if (bytes > EPHEMERAL_CONTEXT_MAX_BYTES) {
      return `The \`ephemeralContext\` of a message exceeds the ${EPHEMERAL_CONTEXT_MAX_BYTES / 1024} KiB limit.`;
    }
  }
  return undefined;
}
