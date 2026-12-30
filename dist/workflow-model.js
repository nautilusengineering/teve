// Workflow-sandbox safe. The AI SDK calls these models inside a workflow, and each call runs in an activity.
// Adapted from `src/provider.ts` of `@temporalio/ai-sdk` 1.24.0 (MIT, see NOTICE).
import { ApplicationFailure } from "@temporalio/common";
import * as wf from "@temporalio/workflow";
import { convertToLanguageModelPrompt } from "ai/internal";
import { MODEL_CONTEXT_OVERFLOW } from "./context-overflow.js";
import { MAX_MODEL_STREAM_ATTEMPTS, readRetryDetails } from "./model-retry.js";
import { providerCosts, readTokenUsage } from "./session-budget.js";
function modelCaller(auth) {
    if (auth?.principalType !== "user")
        return {};
    const { attributes, authenticator, issuer, principalId, principalType, subject } = auth;
    return { caller: { attributes, authenticator, issuer, principalId, principalType, subject } };
}
/** Models whose calls run in the `invokeModel` and `invokeModelStreaming` activities, with these options. */
export function activityModels({ streamingTopic, allowEmptyStop, recovery, ...options }, recordUsage) {
    const activities = wf.proxyActivities(options);
    const recovered = async (modelId, invoke) => {
        try {
            const result = await invoke();
            if (result?.adjustment !== undefined)
                recovery?.set(modelId, result.adjustment);
            return result;
        }
        catch (error) {
            const retry = error instanceof wf.ActivityFailure && error.cause instanceof ApplicationFailure
                ? readRetryDetails(error.cause.details) : undefined;
            if (retry?.adjustment !== undefined)
                recovery?.set(modelId, retry.adjustment);
            if (retry?.spentUsage !== undefined)
                recordUsage?.(retry.spentUsage);
            throw error;
        }
    };
    const record = (result) => {
        if (recordUsage === undefined)
            return;
        const usage = readTokenUsage(result.usage, result.budgetCosts ?? providerCosts(result.providerMetadata));
        if (result.spentUsage !== undefined)
            recordUsage(result.spentUsage);
        if (usage !== undefined)
            recordUsage(usage);
    };
    return {
        languageModel: (modelId, compact, onResult, onStreaming, caller, credentialed) => ({
            specificationVersion: "v4",
            provider: "temporal",
            modelId,
            supportedUrls: {},
            async doGenerate(options) {
                const adjustment = recovery?.get(modelId);
                const result = await recovered(modelId, () => (credentialed ? credentialed(options, undefined, undefined, adjustment) : activities.invokeModel({ modelId, options, ...modelCaller(caller), ...(adjustment !== undefined && { adjustment }) })));
                // The result is the provider's own. Without this check, a provider that returns nothing fails the
                // workflow task, and Temporal retries the task without end.
                if (result == null)
                    throw ApplicationFailure.nonRetryable("Received undefined response from model activity.");
                // The activity boundary turns the date into a string.
                if (result.response?.timestamp) {
                    const timestamp = new Date(result.response.timestamp);
                    if (!Number.isNaN(timestamp.getTime()))
                        result.response.timestamp = timestamp;
                }
                record(result);
                record(result);
                return result;
            },
            async doStream(options) {
                if (streamingTopic === undefined) {
                    throw ApplicationFailure.nonRetryable("This model cannot stream. Pass `streamingTopic` to `activityModels`.");
                }
                const run = async (options, retryState) => {
                    const adjustment = recovery?.get(modelId);
                    onStreaming?.(true);
                    try {
                        return await recovered(modelId, () => credentialed
                            ? credentialed(options, streamingTopic, retryState, adjustment)
                            : activities.invokeModelStreaming({
                                modelId, options, streamingTopic, allowEmptyStop, ...modelCaller(caller),
                                ...(adjustment !== undefined && { adjustment }),
                                ...(retryState !== undefined && { retryState: { ...retryState, adjustment: adjustment ?? retryState.adjustment } }),
                            }));
                    }
                    finally {
                        onStreaming?.(false);
                    }
                };
                let result;
                try {
                    result = await run(options);
                }
                catch (error) {
                    if (compact === undefined ||
                        !(error instanceof wf.ActivityFailure) ||
                        !(error.cause instanceof ApplicationFailure) ||
                        error.cause.type !== MODEL_CONTEXT_OVERFLOW ||
                        !wf.patched("compact-on-model-context-overflow"))
                        throw error;
                    const spent = readRetryDetails(error.cause.details);
                    if (spent !== undefined && spent.calls >= MAX_MODEL_STREAM_ATTEMPTS)
                        throw error;
                    const retry = await compact();
                    if (retry === undefined)
                        throw error;
                    const prompt = await convertToLanguageModelPrompt({
                        prompt: retry,
                        supportedUrls: {},
                        download: async (requests) => requests.map(() => null),
                        provider: "temporal",
                    });
                    result = await run({ ...options, prompt, providerOptions: retry.providerOptions ?? options.providerOptions }, spent === undefined ? undefined : { ...spent, spentUsage: undefined });
                }
                record(result);
                onResult?.(result);
                // The activity published the parts as they arrived. This stream gives the AI SDK the finished content.
                const stream = new ReadableStream({
                    start(controller) {
                        controller.enqueue({ type: "stream-start", warnings: result.warnings });
                        result.content.forEach((item, index) => {
                            const id = `part-${index}`;
                            if (item.type === "text") {
                                controller.enqueue({ type: "text-start", id });
                                controller.enqueue({ type: "text-delta", id, delta: item.text });
                                controller.enqueue({
                                    type: "text-end",
                                    id,
                                    ...(item.providerMetadata !== undefined && { providerMetadata: item.providerMetadata }),
                                });
                            }
                            else if (item.type === "reasoning") {
                                controller.enqueue({ type: "reasoning-start", id });
                                controller.enqueue({ type: "reasoning-delta", id, delta: item.text });
                                // The AI SDK reads a reasoning block's metadata from the last part that has some. The provider
                                // needs it, such as Anthropic's thinking signature, to accept the block on the next call.
                                controller.enqueue({
                                    type: "reasoning-end",
                                    id,
                                    ...(item.providerMetadata !== undefined && { providerMetadata: item.providerMetadata }),
                                });
                            }
                            else {
                                controller.enqueue(item);
                            }
                        });
                        controller.enqueue({ type: "finish", finishReason: result.finishReason, usage: result.usage });
                        controller.close();
                    },
                });
                return { stream, request: result.request, response: result.response };
            },
        }),
    };
}
