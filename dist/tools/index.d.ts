export type { Dynamic, DynamicContext, ToolAnswer, ToolAskOptions, ToolContext, ToolDefinition, ToolLabelDefinition, ToolResultOf, ToolQuestion, ToolQuestionOption, WorkflowToolContext, WorkflowToolDefinition, } from "../define.js";
export { defineDynamic, defineTool, defineWorkflowTool, disableTool } from "../define.js";
export type { ToolModelOutput, ToolModelOutputContext, ToolModelOutputPart } from "../vendor/eve/tools/model-output.js";
export { offloadContent, type OffloadContentOptions } from "../vendor/eve/tools/offload-content.js";
import { toolOutputPart as eveToolOutputPart } from "../vendor/eve/tools/model-output-builders.js";
export declare const toolOutput: {
    text: (value: string) => import("../vendor/eve/tools/model-output.js").ToolModelOutput;
    json: (value: unknown) => import("../vendor/eve/tools/model-output.js").ToolModelOutput;
    errorText: (value: string) => import("../vendor/eve/tools/model-output.js").ToolModelOutput;
    content: (value: readonly import("../vendor/eve/tools/model-output.js").ToolModelOutputPart[]) => import("../vendor/eve/tools/model-output.js").ToolModelOutput;
};
export type * from "../approval/definition.js";
export declare const toolOutputPart: {
    text: (text: string) => import("../vendor/eve/tools/model-output.js").ToolModelOutputPart;
    file: (...args: Parameters<typeof eveToolOutputPart.file>) => import("../vendor/eve/tools/model-output.js").ToolModelOutputPart;
    fileUrl: (...args: Parameters<typeof eveToolOutputPart.fileUrl>) => import("../vendor/eve/tools/model-output.js").ToolModelOutputPart;
};
export type { TokenResult, ToolAuthDefinition, ToolAuthOptions, ToolAuthProvider } from "./auth.js";
