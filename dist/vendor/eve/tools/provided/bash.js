// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/tools/provided/bash.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { BASH_MAX_YIELD_SECONDS, BASH_YIELD_SECONDS, resolveBashYieldSeconds, } from "../../sandbox/runtime/bash.js";
import { frameworkTool, promotesToTask } from "../../../../sandbox/shims/tools.js";
import { toolOutput } from "../model-output-builders.js";
import { toolLabel } from "../../../../sandbox/shims/tools.js";
import { defineTool } from "../../../../sandbox/shims/tools.js";
import { defineJsonSchema } from "../../../../sandbox/shims/tools.js";
export { BASH_MAX_YIELD_SECONDS, BASH_YIELD_SECONDS, resolveBashYieldSeconds };
function createBashInputSchema(yieldSeconds) {
    return defineJsonSchema({
        type: "object",
        properties: {
            command: { type: "string", description: "The shell command to execute." },
            timeout: {
                type: "number",
                description: `Seconds to wait. Explicit values up to ${BASH_MAX_YIELD_SECONDS} kill on expiry; omit or pass >${BASH_MAX_YIELD_SECONDS} to wait up to ${yieldSeconds}s then continue as a background task.`,
            },
        },
        required: ["command"],
        additionalProperties: false,
    });
}
export const BASH_INPUT_SCHEMA = createBashInputSchema(BASH_YIELD_SECONDS);
export const BASH_OUTPUT_SCHEMA = defineJsonSchema({
    oneOf: [
        {
            type: "object",
            properties: {
                status: { const: "completed" },
                exitCode: { type: "number" },
                stderr: { type: "string" },
                stdout: { type: "string" },
                truncated: { type: "boolean" },
            },
            required: ["status", "exitCode", "stderr", "stdout", "truncated"],
            additionalProperties: false,
        },
        {
            type: "object",
            properties: {
                status: { const: "running" },
                pid: { type: "number" },
                outputDirectory: { type: "string" },
                message: { type: "string" },
                stderr: { type: "string" },
                stdout: { type: "string" },
                truncated: { type: "boolean" },
            },
            required: ["status", "pid", "outputDirectory", "message", "stderr", "stdout", "truncated"],
            additionalProperties: false,
        },
    ],
});
export function createBashTool(options = {}) {
    const yieldSeconds = resolveBashYieldSeconds(options.yieldSeconds);
    return frameworkTool(defineTool({
        label: { start: (input) => toolLabel("Run", input.command) },
        description: `Execute a shell command in the workspace. Pass an explicit \`timeout\` (up to ${BASH_MAX_YIELD_SECONDS}s) to kill on expiry, or omit / pass >${BASH_MAX_YIELD_SECONDS}s to wait up to ${yieldSeconds}s then continue as a background task whose result arrives on completion. Returns stdout, then any stderr under \`[stderr]\` (or \`(no output)\`); non-zero exits end with \`[exit code: N]\`.`,
        execute: promotesToTask(async (input, ctx) => {
            const bashInput = input;
            const onTimeout = bashInput.timeout !== undefined &&
                Number.isFinite(bashInput.timeout) &&
                bashInput.timeout <= BASH_MAX_YIELD_SECONDS
                ? "kill"
                : "background";
            const { executeBashOnSandbox } = await import("../../sandbox/runtime/bash.js");
            return await executeBashOnSandbox(await ctx.getSandbox(), bashInput, {
                abortSignal: ctx.abortSignal,
                allowTaskPromotion: ctx.allowTaskPromotion === true,
                onTimeout,
                yieldSeconds,
            });
        }),
        inputSchema: yieldSeconds === BASH_YIELD_SECONDS
            ? BASH_INPUT_SCHEMA
            : createBashInputSchema(yieldSeconds),
        outputSchema: BASH_OUTPUT_SCHEMA,
        toModelOutput: bashModelOutput,
    }));
}
/**
 * Framework-provided `bash` tool for running shell commands in the agent's sandbox.
 */
export const bash = createBashTool();
const BASH_OUTPUT_KEYS = new Set([
    "exitCode",
    "message",
    "outputDirectory",
    "pid",
    "status",
    "stderr",
    "stdout",
    "truncated",
]);
function bashModelOutput(output) {
    if (typeof output === "string")
        return toolOutput.text(output);
    if (!isBashResult(output))
        return toolOutput.json(output);
    const text = [output.stdout, output.stderr && `[stderr]\n${output.stderr}`]
        .filter((stream) => stream.length > 0)
        .map((stream) => (stream.endsWith("\n") ? stream : `${stream}\n`))
        .join("\n");
    if (output.status === "running")
        return toolOutput.text(`${text}${output.message}`);
    if (output.exitCode !== 0)
        return toolOutput.errorText(`${text}[exit code: ${output.exitCode}]`);
    return toolOutput.text(text === "" ? "(no output)" : text);
}
function isBashResult(output) {
    if (typeof output !== "object" || output === null)
        return false;
    const value = output;
    return (Object.keys(value).every((key) => BASH_OUTPUT_KEYS.has(key)) &&
        typeof value.stdout === "string" &&
        typeof value.stderr === "string" &&
        ((value.status === "completed" && typeof value.exitCode === "number") ||
            (value.status === "running" && typeof value.message === "string")));
}
export default bash;
