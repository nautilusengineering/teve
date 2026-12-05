// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/tools/provided/ask-question-workflow.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { WorkflowToolContext } from "../../../../sandbox/shims/tools.js";
import { askQuestionBody } from "./ask-question-body.js";
import type { AskQuestionInput, AskQuestionOutput } from "./ask-question.js";

/** `ask_question` as Workflow runs it: {@link askQuestionBody}, in a durable run. */
export async function executeAskQuestionTool(
  input: AskQuestionInput,
  ctx: WorkflowToolContext,
): Promise<AskQuestionOutput> {
  "use workflow";

  return await askQuestionBody(input, ctx);
}
