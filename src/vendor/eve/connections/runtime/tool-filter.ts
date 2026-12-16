// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/connections/runtime/tool-filter.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { ToolFilterDefinition } from "../../shared/connection-types.js";

export function passesToolFilter(
  names: readonly string[],
  filter: Readonly<ToolFilterDefinition> | undefined,
): boolean {
  if (filter === undefined) {
    return true;
  }
  if ("allow" in filter) {
    return names.some((name) => filter.allow.includes(name));
  }
  return !names.some((name) => filter.block.includes(name));
}
