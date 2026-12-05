import { experimental_decide, type Experimental_DecisionModel } from "ai";
import type { ApprovalPolicy } from "../../approval/definition.js";
import { markSteered, rememberOnce } from "../../approval/evaluation.js";
import { assertJsonBudget, plainJson } from "../../dynamic-step.js";
import type { AgentModelOptionsDefinition } from "../../prompt-cache.js";

export type * from "../../approval/definition.js";

export interface AutoApprovalOptions {
  readonly model?: Experimental_DecisionModel;
  readonly modelOptions?: Pick<AgentModelOptionsDefinition, "providerOptions">;
  readonly instructions?: string;
  readonly criteria?: { readonly clear?: string; readonly caution?: string };
}

export function always<T = unknown>(): ApprovalPolicy<T> {
  return () => "user-approval";
}

export function never<T = unknown>(): ApprovalPolicy<T> {
  return () => "not-applicable";
}

export function once<T = unknown>(): ApprovalPolicy<T> {
  if (arguments.length !== 0) throw new TypeError("once() does not accept options.");
  return (context) => rememberOnce(context);
}

export function steered<T = unknown>(): ApprovalPolicy<T> {
  return (context) => {
    const { session } = context;
    if (!session.auth.steeredBy?.length && !session.auth.steeredByUnidentified) return undefined;
    if (session.auth.current?.principalType !== "user" || !session.auth.current.principalId) {
      return { type: "denied", reason: "Other people's messages steered this turn, and it has no signed-in caller to approve the call." };
    }
    markSteered(context);
    return "user-approval";
  };
}

export function auto<T = unknown>(options: AutoApprovalOptions = {}): ApprovalPolicy<T> {
  return async (ctx) => {
    try {
      ctx.abortSignal.throwIfAborted();
      const input = plainJson(ctx.toolInput ?? null, "Approval input");
      assertJsonBudget(input, 64 * 1024, "Approval input");
      const result = await experimental_decide({
        model: options.model ?? "typesafe-ai/jev",
        state: { action: { tool: ctx.toolName, input } },
        questions: {
          permission: {
            type: "choice",
            instructions: options.instructions ??
              "Review the exact action. Ask for approval for destructive changes, credential exposure, financial transactions, deployments, external communication, privilege changes, or unclear effects.",
            criteria: {
              clear: options.criteria?.clear ?? "The action is routine and low impact.",
              caution: options.criteria?.caution ?? "The action is dangerous or its important effects are unclear.",
            },
          },
        },
        maxRetries: 0,
        abortSignal: AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(30_000)]),
        providerOptions: options.modelOptions?.providerOptions,
      });
      return result.answers.permission.choice === "clear" ? "approved" : "user-approval";
    } catch {
      ctx.abortSignal.throwIfAborted();
      return "user-approval";
    }
  };
}
