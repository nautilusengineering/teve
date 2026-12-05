import { type WorkflowExecuteToolDefinition } from "../../../../sandbox/shims/tools.js";
import { type InterruptedOutput } from "./interrupted.js";
export declare const ASK_QUESTION_TOOL_DESCRIPTION: string;
/**
 * Input to the `ask_question` tool: the question and, for a decision, the options to choose from.
 */
export interface AskQuestionInput {
    options?: {
        description: string;
        label: string;
    }[];
    question: string;
}
/**
 * Result of the `ask_question` tool: the answer, an interruption when a new message arrived first,
 * or `unavailable` when no one can answer in the session.
 */
export type AskQuestionOutput = {
    answer: string;
    status: "answered";
} | InterruptedOutput | {
    status: "unavailable";
};
export declare const ASK_QUESTION_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<AskQuestionInput>;
/**
 * Defines the opt-in `ask_question` tool.
 *
 * Export it from `agent/tools/ask_question.ts`:
 *
 * ```ts
 * import { askQuestion } from "eve/tools/ask_question";
 *
 * export default askQuestion;
 * ```
 *
 * Each call runs as a durable workflow that asks through `ctx.ask()`, so the
 * turn waits for the answer without holding an application runtime open. A new
 * message that does not answer the question withdraws it.
 */
export declare const askQuestion: WorkflowExecuteToolDefinition<AskQuestionInput, AskQuestionOutput>;
