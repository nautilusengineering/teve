// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/tools/provided/ask-question-body.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import type { ToolAnswer, ToolQuestion, WorkflowToolContext } from "../../../../sandbox/shims/tools.js";
import type { AskQuestionInput, AskQuestionOutput } from "./ask-question.js";

export async function askQuestionBody(
  input: AskQuestionInput,
  ctx: WorkflowToolContext,
): Promise<AskQuestionOutput> {
  const answer = await ctx.ask(toAskQuestionRequest(input));
  return toAskQuestionOutput(answer);
}

export function toAskQuestionRequest(input: AskQuestionInput): ToolQuestion {
  const options = input.options?.map((option) => ({
    description: option.description,
    id: option.label,
    label: option.label,
  }));
  return {
    allowFreeform: true,
    display: options === undefined ? "text" : "select",
    prompt: input.question,
    ...(options !== undefined && { options }),
  };
}

export function toAskQuestionOutput(answer: ToolAnswer): AskQuestionOutput {
  switch (answer.status) {
    case "answered":
      return { answer: answer.optionId ?? answer.text ?? "", status: "answered" };
    case "cancelled":
      return { interrupted: true };
    case "unavailable":
      return { status: "unavailable" };
  }
}
