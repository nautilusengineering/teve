// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/sandbox/bindings/vercel-tool-sessions.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { VercelCreateOptions } from "./vercel-sdk-types.js";

export const VERCEL_TOOL_SESSION_SNAPSHOT_EXPIRATION_MS = 24 * 60 * 60 * 1000;

export function withToolSessionRetention(options: VercelCreateOptions): VercelCreateOptions {
  return {
    ...options,
    keepLastSnapshots: { count: 1 },
    snapshotExpiration: VERCEL_TOOL_SESSION_SNAPSHOT_EXPIRATION_MS,
  };
}
