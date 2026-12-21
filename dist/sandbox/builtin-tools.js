import { toolOutputOf } from "../tools/progress.js";
import { invalidInput, schemaProblem } from "../json-schema.js";
import bash from "../vendor/eve/tools/provided/bash.js";
import editFile from "../vendor/eve/tools/provided/edit-file.js";
import readFile from "../vendor/eve/tools/provided/read-file.js";
import writeFile from "../vendor/eve/tools/provided/write-file.js";
import { defaultToolModelOutput } from "../vendor/eve/tools/model-output.js";
import { toolOutput } from "../vendor/eve/tools/model-output-builders.js";
import { toolMediaEnabled } from "../tools/read-file-media.js";
// An agent's files import teve from the built package while tests run teve
// from source. Both copies must read the same mark.
const EVE_TOOL = Symbol.for("teve.eve-tool");
export const isEveTool = (definition) => definition[EVE_TOOL] === true;
const toolSchema = (schema) => "jsonSchema" in schema ? schema : { jsonSchema: schema };
const WORKFLOW_TOOL = Symbol.for("teve.workflow-tool");
export const workflowToolKind = (definition) => definition[WORKFLOW_TOOL];
export function workflowTool(kind, tool) {
    const definition = {
        description: tool.description,
        inputSchema: toolSchema(tool.inputSchema).jsonSchema,
        execute() {
            throw new Error(`The session workflow runs ${kind}. Only its description can change.`);
        },
    };
    return Object.assign(definition, { [WORKFLOW_TOOL]: kind });
}
function rawTool(tool) {
    const { jsonSchema, prepare, check } = toolSchema(tool.inputSchema);
    return {
        description: tool.description,
        inputSchema: jsonSchema,
        async execute(raw, ctx) {
            const input = (prepare ? prepare(raw) : raw);
            const problem = schemaProblem(jsonSchema, input, "input") ?? check?.(input);
            if (problem !== undefined)
                throw invalidInput(problem);
            return await tool.execute(input, {
                getSandbox: () => ctx.getSandbox(),
                abortSignal: ctx.abortSignal,
                session: { id: ctx.sessionId },
            });
        },
    };
}
export function flattenToolModelOutput(shown) {
    switch (shown.type) {
        case "text":
        case "json":
            return shown.value;
        case "error-text":
            throw new Error(shown.value);
        case "content": {
            const text = shown.value.flatMap((part) => (part.type === "text" ? [part.text] : []));
            const files = shown.value.some((part) => part.type !== "text");
            return [...text, ...(files ? ["teve cannot show this file's content to the model."] : [])].join("\n");
        }
    }
}
export function adapt(tool) {
    const raw = rawTool(tool);
    const definition = {
        ...raw,
        async execute(input, ctx) {
            const output = await toolOutputOf(raw.execute(input, ctx));
            if (tool.toModelOutput === undefined)
                return output;
            return flattenToolModelOutput(await tool.toModelOutput(output, {
                callId: ctx.callId,
                defaultModelOutput: defaultToolModelOutput,
                getSandbox: () => ctx.getSandbox().catch(() => undefined),
                toolName: ctx.toolName,
            }));
        },
    };
    return Object.assign(definition, { [EVE_TOOL]: true });
}
const SANDBOX_REQUIRED = Symbol.for("teve.sandbox-required");
export const requiresSandbox = (definition) => definition[SANDBOX_REQUIRED] === true;
export function sandboxTool(tool) {
    const definition = rawTool(tool);
    definition.toModelOutput = (tool.toModelOutput ?? defaultToolModelOutput);
    return Object.assign(definition, { [EVE_TOOL]: true, [SANDBOX_REQUIRED]: true });
}
export const readFileTool = Object.assign(sandboxTool({
    ...readFile,
    description: readFile.description.replace("are sent as attachments.", "are sent as attachments when tool artifact storage is enabled."),
    toModelOutput: (output, context) => output.file && !toolMediaEnabled()
        ? toolOutput.text(output.content)
        : readFile.toModelOutput(output, context),
}), { readOnly: true });
export const SANDBOX_TOOLS = [
    ["bash", adapt(bash)],
    ["read_file", readFileTool],
    ["write_file", adapt(writeFile)],
    ["edit_file", adapt(editFile)],
];
