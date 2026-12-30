export { defineDynamic, defineTool, defineWorkflowTool, disableTool } from "../define.js";
export { offloadContent } from "../vendor/eve/tools/offload-content.js";
import { declareToolFile } from "./media-declarations.js";
import { toolOutput as eveToolOutput, toolOutputPart as eveToolOutputPart } from "../vendor/eve/tools/model-output-builders.js";
export const toolOutput = {
    text: eveToolOutput.text,
    json: eveToolOutput.json,
    errorText: eveToolOutput.errorText,
    content: eveToolOutput.content,
};
export const toolOutputPart = {
    text: eveToolOutputPart.text,
    file: (...args) => declareToolFile(eveToolOutputPart.file(...args)),
    fileUrl: (...args) => declareToolFile(eveToolOutputPart.fileUrl(...args)),
};
