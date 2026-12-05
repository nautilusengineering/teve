// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/protocol/v26-lines.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isStoredLine } from "./session-events/envelope.js";

export function isV26Line(record: unknown): boolean {
  return (
    typeof record === "object" &&
    record !== null &&
    !Array.isArray(record) &&
    typeof (record as { readonly type?: unknown }).type === "string" &&
    !isStoredLine(record)
  );
}
