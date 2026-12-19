// Copied from vercel/eve@5f2d01710af1, packages/eve-code/extension/instructions/project.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { defineDynamic, defineInstructions } from "../../../../../../extensions/shims/instructions.js";
import { formatProjectInstructions, readProjectInstructions } from "../lib/project-instructions.js";
export default defineDynamic(async (ctx) => {
    if (ctx.turn === null)
        return null;
    try {
        const file = await ctx.memo("project-instructions", async () => readProjectInstructions(await ctx.getSandbox()));
        return file === null
            ? null
            : defineInstructions({ content: formatProjectInstructions(file), role: "user" });
    }
    catch {
        return null;
    }
});
