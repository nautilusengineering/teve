// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/backcompat/v26/lines.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isStoredLine } from "../../protocol/session-events/envelope.js";

export function isV26Line(record: unknown): boolean {
  return (
    typeof record === "object" &&
    record !== null &&
    !Array.isArray(record) &&
    typeof (record as { readonly type?: unknown }).type === "string" &&
    !isStoredLine(record)
  );
}
