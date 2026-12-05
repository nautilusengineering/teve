// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/runtime/workspace/types.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const WORKSPACE_ROOT = "/workspace";

export interface WorkspaceRuntimeSpec {
  readonly rootEntries: readonly string[];
}
