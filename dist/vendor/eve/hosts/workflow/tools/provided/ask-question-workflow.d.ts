import type { WorkflowToolContext } from "../../../../../../sandbox/shims/tools.js";
import type { AskQuestionInput, AskQuestionOutput } from "../../../../tools/provided/ask-question.js";
/** `ask_question` as Workflow runs it: {@link askQuestionBody}, in a durable run. */
export declare function executeAskQuestionTool(input: AskQuestionInput, ctx: WorkflowToolContext): Promise<AskQuestionOutput>;
