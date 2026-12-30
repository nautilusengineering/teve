// Copied from vercel/eve@5f2d01710af1, packages/eve/src/extensions/git/tools.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineGhTool } from "./extension/lib/gh-tool.js";
import extension from "./extension/extension.js";

/** The Connect-brokered `gh` tool, bound to the `eve/extensions/git` mount's `github` config. */
export const gh = defineGhTool(() => extension.config.github);
