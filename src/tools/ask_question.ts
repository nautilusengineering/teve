import { workflowTool } from "../sandbox/builtin-tools.js";
import { askQuestion as eveTool } from "../vendor/eve/tools/provided/ask-question.js";

/** Asks the person in the session a question and waits for an answer. */
export const askQuestion = workflowTool("ask_question", eveTool);

export default askQuestion;
