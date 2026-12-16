// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/hosts/workflow/tools/provided/ask-question-workflow.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { WorkflowToolContext } from "../../../../../../sandbox/shims/tools.js";
import { askQuestionBody } from "../../../../tools/provided/ask-question-body.js";
import type { AskQuestionInput, AskQuestionOutput } from "../../../../tools/provided/ask-question.js";

/** `ask_question` as Workflow runs it: {@link askQuestionBody}, in a durable run. */
export async function executeAskQuestionTool(
  input: AskQuestionInput,
  ctx: WorkflowToolContext,
): Promise<AskQuestionOutput> {
  "use workflow";

  return await askQuestionBody(input, ctx);
}
