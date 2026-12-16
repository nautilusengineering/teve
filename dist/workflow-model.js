// Workflow-sandbox safe. The AI SDK calls these models inside a workflow, and each call runs in an activity.
// Adapted from `src/provider.ts` of `@temporalio/ai-sdk` 1.24.0 (MIT, see NOTICE).
import { ApplicationFailure } from "@temporalio/common";
import * as wf from "@temporalio/workflow";
function isRetryableStreamError(error) {
    if (wf.isCancellation(error))
        return false;
    if (error instanceof wf.ActivityFailure && error.cause instanceof ApplicationFailure) {
        return !error.cause.nonRetryable || error.cause.type === "EagerStreamInterrupted";
    }
    if (error instanceof ApplicationFailure) {
        return !error.nonRetryable || error.type === "EagerStreamInterrupted";
    }
    return true;
}
/** Models whose calls run in the `invokeModel` and `invokeModelStreaming` activities, with these options. */
export function activityModels({ streamingTopic, eagerStep, ...options }) {
    const maxStreamAttempts = options.retry?.maximumAttempts ?? 3;
    const activities = wf.proxyActivities(options);
    const eagerActivities = eagerStep === undefined
        ? activities
        : wf.proxyActivities({ ...options, retry: { ...options.retry, maximumAttempts: 1 } });
    return {
        languageModel: (modelId) => ({
            specificationVersion: "v4",
            provider: "temporal",
            modelId,
            supportedUrls: {},
            async doGenerate(options) {
                const result = await activities.invokeModel({ modelId, options });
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
                return result;
            },
            async doStream(options) {
                if (streamingTopic === undefined) {
                    throw ApplicationFailure.nonRetryable("This model cannot stream. Pass `streamingTopic` to `activityModels`.");
                }
                let activeEager = eagerStep?.();
                let result;
                if (activeEager === undefined) {
                    result = await activities.invokeModelStreaming({ modelId, options, streamingTopic });
                }
                else {
                    let attemptOptions = options;
                    for (let attempt = 1;; attempt += 1) {
                        try {
                            result = await eagerActivities.invokeModelStreaming({
                                modelId,
                                options: attemptOptions,
                                streamingTopic,
                                eager: { stepId: activeEager.stepId },
                            });
                            break;
                        }
                        catch (error) {
                            if (wf.isCancellation(error)) {
                                await activeEager.onStreamError(error);
                                throw error;
                            }
                            const recovery = await activeEager.onStreamError(error);
                            if (!recovery.retry || !isRetryableStreamError(error) || attempt >= maxStreamAttempts)
                                throw error;
                            if (recovery.note !== undefined) {
                                attemptOptions = {
                                    ...attemptOptions,
                                    prompt: [
                                        ...attemptOptions.prompt,
                                        { role: "user", content: [{ type: "text", text: recovery.note }] },
                                    ],
                                };
                            }
                            await wf.sleep(1_000 * attempt);
                            const nextEager = eagerStep?.();
                            if (nextEager === undefined)
                                throw error;
                            activeEager = nextEager;
                        }
                    }
                    const completedCalls = result.content.flatMap((item) => item.type === "tool-call"
                        ? [{ toolCallId: item.toolCallId, toolName: item.toolName, input: item.input }]
                        : []);
                    await activeEager.onCompleted(completedCalls);
                }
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
