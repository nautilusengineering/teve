export function callableInProgram(tool) {
    return tool.providerTool === undefined && tool.clientOutputSchema === undefined && !tool.taskRead && !tool.authoredWorkflow && !tool.endsTurn &&
        (tool.workflow === undefined || tool.workflow === "sleep" || tool.workflow === "ask_question");
}
