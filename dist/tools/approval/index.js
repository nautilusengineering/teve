import { experimental_decide } from "ai";
import { markSteered, rememberOnce } from "../../approval/evaluation.js";
import { assertJsonBudget, plainJson } from "../../dynamic-step.js";
export function always() {
    return () => "user-approval";
}
export function never() {
    return () => "not-applicable";
}
export function once() {
    if (arguments.length !== 0)
        throw new TypeError("once() does not accept options.");
    return (context) => rememberOnce(context);
}
export function steered() {
    return (context) => {
        const { session } = context;
        if (!session.auth.steeredBy?.length && !session.auth.steeredByUnidentified)
            return undefined;
        if (session.auth.current?.principalType !== "user" || !session.auth.current.principalId) {
            return { type: "denied", reason: "Other people's messages steered this turn, and it has no signed-in caller to approve the call." };
        }
        markSteered(context);
        return "user-approval";
    };
}
export function auto(options = {}) {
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
        }
        catch {
            ctx.abortSignal.throwIfAborted();
            return "user-approval";
        }
    };
}
