// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/sandbox/workspace-types.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const WORKSPACE_ROOT = "/workspace";

export interface WorkspaceRuntimeSpec {
  readonly rootEntries: readonly string[];
}
