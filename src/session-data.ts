import { clientJson } from "./client-tool-schema.js";
import type { DataEmittedData } from "./vendor/eve/protocol/session-events/families/data.js";

export function sessionData({ kind, value, id }: DataEmittedData): DataEmittedData {
  if (typeof kind !== "string" || !kind.trim()) throw new TypeError("emitData requires a non-empty kind.");
  if (id !== undefined && (typeof id !== "string" || !id.length)) {
    throw new TypeError("emitData requires a non-empty id when provided.");
  }
  const payload = { kind, value, ...(id !== undefined && { id }) };
  return clientJson(payload, "emitData payload", 16 * 1024).value as typeof payload;
}
