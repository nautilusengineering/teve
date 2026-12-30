// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/tools/provided/glob.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { executeGlobOnSandbox } from "../../sandbox/runtime/glob-tool.js";
import { toolOutput } from "../model-output-builders.js";
import { toolLabel } from "../../../../sandbox/shims/tools.js";
import { defineTool } from "../../../../sandbox/shims/tools.js";
import { defineJsonSchema } from "../../../../sandbox/shims/tools.js";
/**
 * Input schema for the provided `glob` tool.
 */
export const GLOB_INPUT_SCHEMA = defineJsonSchema({
    type: "object",
    properties: {
        limit: {
            type: "integer",
            minimum: 1,
            maximum: 1000,
            description: "Maximum number of results to return. Defaults to 100.",
        },
        path: {
            type: "string",
            description: "The directory to search in: absolute, relative to the workspace root, or beginning with ~/ or $HOME/. " +
                "Omit to search the workspace root.",
        },
        pattern: {
            type: "string",
            description: 'The glob pattern to match files against (e.g. "**/*.ts", "src/**/*.js").',
        },
    },
    required: ["pattern"],
    additionalProperties: false,
});
/**
 * Output schema for the provided `glob` tool.
 */
export const GLOB_OUTPUT_SCHEMA = defineJsonSchema({
    type: "object",
    properties: {
        content: { type: "string" },
        count: { type: "integer" },
        path: { type: "string" },
        truncated: { type: "boolean" },
    },
    required: ["content", "count", "path", "truncated"],
    additionalProperties: false,
});
/**
 * Framework-owned executor that delegates to the default sandbox.
 */
export const glob = frameworkTool(defineTool({
    label: { start: (input) => toolLabel("Find", input.pattern) },
    description: [
        "Fast file pattern matching tool that works with any codebase size.",
        "",
        "Usage:",
        '- Supports glob patterns like "**/*.js" or "src/**/*.ts".',
        "- Returns matching file paths.",
        "- Call this tool in parallel when you know there are multiple patterns to search for.",
    ].join("\n"),
    async execute(input, ctx) {
        return await executeGlobOnSandbox(await ctx.getSandbox(), input);
    },
    inputSchema: GLOB_INPUT_SCHEMA,
    outputSchema: GLOB_OUTPUT_SCHEMA,
    toModelOutput: globModelOutput,
}));
const GLOB_OUTPUT_KEYS = new Set(["content", "count", "path", "truncated"]);
function globModelOutput(output) {
    if (typeof output === "string")
        return toolOutput.text(output);
    if (isGlobResult(output)) {
        return toolOutput.text(output.content.length === 0 ? "No files found" : output.content);
    }
    return toolOutput.json(output);
}
function isGlobResult(output) {
    if (typeof output !== "object" || output === null)
        return false;
    const value = output;
    return (Object.keys(value).every((key) => GLOB_OUTPUT_KEYS.has(key)) &&
        typeof value.content === "string" &&
        typeof value.count === "number" &&
        typeof value.path === "string" &&
        typeof value.truncated === "boolean");
}
export default glob;
import { frameworkTool } from "../../../../sandbox/shims/tools.js";
