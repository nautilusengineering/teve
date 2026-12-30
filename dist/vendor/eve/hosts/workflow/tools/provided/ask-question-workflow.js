import { askQuestionBody } from "../../../../tools/provided/ask-question-body.js";
/** `ask_question` as Workflow runs it: {@link askQuestionBody}, in a durable run. */
export async function executeAskQuestionTool(input, ctx) {
    "use workflow";
    return await askQuestionBody(input, ctx);
}
