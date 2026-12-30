// Copied from vercel/eve@5f2d01710af1, packages/eve-git/extension/tools/gh.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineDynamic } from "../../../../../../extensions/shims/tools.js";

import extension from "../extension.js";
import { defineGhTool } from "../lib/gh-tool.js";

export default defineDynamic(() =>
  extension.config.github === undefined ? null : defineGhTool(() => extension.config.github),
);
