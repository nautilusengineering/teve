// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/execution/tools/file-state.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { posix } from "node:path";

export function normalizeModelPath(path: string): string {
  return posix.normalize(path);
}
