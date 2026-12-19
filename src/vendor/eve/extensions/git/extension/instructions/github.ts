// Copied from vercel/eve@5f2d01710af1, packages/eve-git/extension/instructions/github.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineDynamic, defineInstructions } from "../../../../../../extensions/shims/instructions.js";

import extension from "../extension.js";
import { githubInstructions } from "../lib/github-guidance.js";

export default defineDynamic(() =>
  defineInstructions({
    content: githubInstructions(
      extension.config.github !== undefined,
      extension.config.github?.principalType === "user",
    ),
  }),
);
