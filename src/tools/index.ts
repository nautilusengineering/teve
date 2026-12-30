export type {
  Dynamic,
  DynamicContext,
  ToolAnswer,
  ToolAskOptions,
  ToolContext,
  ToolDefinition,
  ToolLabelDefinition,
  ToolResultOf,
  ToolQuestion,
  ToolQuestionOption,
  WorkflowToolContext,
  WorkflowToolDefinition,
} from "../define.js";
export { defineDynamic, defineTool, defineWorkflowTool, disableTool } from "../define.js";

export type { ToolModelOutput, ToolModelOutputContext, ToolModelOutputPart } from "../vendor/eve/tools/model-output.js";
export { offloadContent, type OffloadContentOptions } from "../vendor/eve/tools/offload-content.js";

import { declareToolFile } from "./media-declarations.js";
import { toolOutput as eveToolOutput, toolOutputPart as eveToolOutputPart } from "../vendor/eve/tools/model-output-builders.js";

export const toolOutput = {
  text: eveToolOutput.text,
  json: eveToolOutput.json,
  errorText: eveToolOutput.errorText,
  content: eveToolOutput.content,
};

export type * from "../approval/definition.js";
export const toolOutputPart = {
  text: eveToolOutputPart.text,
  file: (...args: Parameters<typeof eveToolOutputPart.file>) => declareToolFile(eveToolOutputPart.file(...args)),
  fileUrl: (...args: Parameters<typeof eveToolOutputPart.fileUrl>) => declareToolFile(eveToolOutputPart.fileUrl(...args)),
};

export type { TokenResult, ToolAuthDefinition, ToolAuthOptions, ToolAuthProvider } from "./auth.js";
