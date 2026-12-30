import type { ToolManifest } from "../../types.js";

export function callableInProgram(tool: ToolManifest): boolean {
  return tool.providerTool === undefined && tool.clientOutputSchema === undefined && !tool.taskRead && !tool.authoredWorkflow && !tool.endsTurn &&
    (tool.workflow === undefined || tool.workflow === "sleep" || tool.workflow === "ask_question");
}
