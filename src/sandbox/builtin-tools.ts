import { toolOutputOf } from "../tools/progress.js";
import type { ClientToolDefinition, ToolContext, ToolDefinition } from "../define.js";
import { invalidInput, type JsonSchema, schemaProblem } from "../json-schema.js";
import type { WorkflowToolKind } from "../types.js";
import bash from "../vendor/eve/tools/provided/bash.js";
import editFile from "../vendor/eve/tools/provided/edit-file.js";
import readFile from "../vendor/eve/tools/provided/read-file.js";
import writeFile from "../vendor/eve/tools/provided/write-file.js";
import { defaultToolModelOutput, type ToolModelOutput } from "../vendor/eve/tools/model-output.js";
import { toolOutput } from "../vendor/eve/tools/model-output-builders.js";
import { toolMediaEnabled } from "../tools/read-file-media.js";
import type { ToolDefinition as EveToolDefinition, ToolSchema } from "./shims/tools.js";

// An agent's files import teve from the built package while tests run teve
// from source. Both copies must read the same mark.
const EVE_TOOL = Symbol.for("teve.eve-tool");

export const isEveTool = (definition: ToolDefinition | ClientToolDefinition): boolean =>
  (definition as { [EVE_TOOL]?: boolean })[EVE_TOOL] === true;

const toolSchema = <INPUT>(schema: EveToolDefinition<INPUT>["inputSchema"]): ToolSchema<INPUT> =>
  "jsonSchema" in schema ? (schema as ToolSchema<INPUT>) : { jsonSchema: schema as JsonSchema };

const WORKFLOW_TOOL = Symbol.for("teve.workflow-tool");

export const workflowToolKind = (definition: ToolDefinition | ClientToolDefinition): WorkflowToolKind | undefined =>
  (definition as { [WORKFLOW_TOOL]?: WorkflowToolKind })[WORKFLOW_TOOL];

export function workflowTool<INPUT, OUTPUT, CONTEXT>(
  kind: WorkflowToolKind,
  tool: EveToolDefinition<INPUT, OUTPUT, CONTEXT>
): ToolDefinition {
  const definition: ToolDefinition = {
    description: tool.description,
    inputSchema: toolSchema(tool.inputSchema).jsonSchema,
    execute() {
      throw new Error(`The session workflow runs ${kind}. Only its description can change.`);
    },
  };
  return Object.assign(definition, { [WORKFLOW_TOOL]: kind });
}

function rawTool<INPUT, OUTPUT>(tool: EveToolDefinition<INPUT, OUTPUT>): ToolDefinition<INPUT, OUTPUT> {
  const { jsonSchema, prepare, check } = toolSchema(tool.inputSchema);
  return {
    description: tool.description,
    inputSchema: jsonSchema,
    async execute(raw, ctx) {
      const input = (prepare ? prepare(raw) : raw) as INPUT;
      const problem = schemaProblem(jsonSchema, input, "input") ?? check?.(input);
      if (problem !== undefined) throw invalidInput(problem);

      return await tool.execute(input, {
        getSandbox: () => ctx.getSandbox(),
        abortSignal: ctx.abortSignal,
        session: { id: ctx.sessionId },
      });
    },
  };
}

export function flattenToolModelOutput(shown: ToolModelOutput): unknown {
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

export function adapt<INPUT, OUTPUT>(tool: EveToolDefinition<INPUT, OUTPUT>): ToolDefinition {
  const raw = rawTool(tool);
  const definition: ToolDefinition = {
    ...raw,
    async execute(input, ctx: ToolContext) {
      const output = await toolOutputOf(raw.execute(input, ctx)) as OUTPUT;
      if (tool.toModelOutput === undefined) return output;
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

export const requiresSandbox = (definition: ToolDefinition | ClientToolDefinition): boolean =>
  (definition as { [SANDBOX_REQUIRED]?: boolean })[SANDBOX_REQUIRED] === true;

export function sandboxTool<INPUT, OUTPUT>(tool: EveToolDefinition<INPUT, OUTPUT>): ToolDefinition<INPUT, OUTPUT> {
  const definition = rawTool(tool);
  definition.toModelOutput = (tool.toModelOutput ?? defaultToolModelOutput) as ToolDefinition<INPUT, OUTPUT>["toModelOutput"];
  return Object.assign(definition, { [EVE_TOOL]: true, [SANDBOX_REQUIRED]: true });
}

export const readFileTool = Object.assign(
  sandboxTool({
    ...readFile,
    description: readFile.description.replace(
      "are sent as attachments.",
      "are sent as attachments when tool artifact storage is enabled."
    ),
    toModelOutput: (output, context) => output.file && !toolMediaEnabled()
      ? toolOutput.text(output.content)
      : readFile.toModelOutput!(output, context),
  }),
  { readOnly: true }
);

export const SANDBOX_TOOLS: ReadonlyArray<readonly [name: string, tool: ToolDefinition]> = [
  ["bash", adapt(bash)],
  ["read_file", readFileTool],
  ["write_file", adapt(writeFile)],
  ["edit_file", adapt(editFile)],
];
