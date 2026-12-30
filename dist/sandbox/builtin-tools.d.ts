import type { ClientToolDefinition, ToolDefinition } from "../define.js";
import type { WorkflowToolKind } from "../types.js";
import { type ToolModelOutput } from "../vendor/eve/tools/model-output.js";
import type { ToolDefinition as EveToolDefinition } from "./shims/tools.js";
export declare const isEveTool: (definition: ToolDefinition | ClientToolDefinition) => boolean;
export declare const workflowToolKind: (definition: ToolDefinition | ClientToolDefinition) => WorkflowToolKind | undefined;
export declare function workflowTool<INPUT, OUTPUT, CONTEXT>(kind: WorkflowToolKind, tool: EveToolDefinition<INPUT, OUTPUT, CONTEXT>): ToolDefinition;
export declare function flattenToolModelOutput(shown: ToolModelOutput): unknown;
export declare function adapt<INPUT, OUTPUT>(tool: EveToolDefinition<INPUT, OUTPUT>): ToolDefinition;
export declare const requiresSandbox: (definition: ToolDefinition | ClientToolDefinition) => boolean;
export declare function sandboxTool<INPUT, OUTPUT>(tool: EveToolDefinition<INPUT, OUTPUT>): ToolDefinition<INPUT, OUTPUT>;
export declare const readFileTool: ToolDefinition<import("../vendor/eve/tools/provided/read-file.js").ReadFileToolInput, import("../vendor/eve/tools/provided/read-file.js").ReadFileToolOutput> & {
    readOnly: boolean;
};
export declare const SANDBOX_TOOLS: ReadonlyArray<readonly [name: string, tool: ToolDefinition]>;
