import type { ToolAnswer, ToolQuestion, WorkflowToolContext } from "../../../../sandbox/shims/tools.js";
import type { AskQuestionInput, AskQuestionOutput } from "./ask-question.js";
export declare function askQuestionBody(input: AskQuestionInput, ctx: WorkflowToolContext): Promise<AskQuestionOutput>;
export declare function toAskQuestionRequest(input: AskQuestionInput): ToolQuestion;
export declare function toAskQuestionOutput(answer: ToolAnswer): AskQuestionOutput;
