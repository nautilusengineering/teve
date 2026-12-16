var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
// Adapted from `src/activities.ts` of `@temporalio/ai-sdk` 1.24.0 (MIT, see NOTICE).
import { fileURLToPath } from "node:url";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { EAGER_TOOL_CALL_SIGNAL, MODEL_RESTART } from "./types.js";
const HEARTBEAT_INTERVAL_MS = 2_000;
const encoder = new TextEncoder();
function mergeMetadata(existing, incoming) {
    if (incoming === undefined)
        return existing;
    const merged = { ...existing };
    for (const [provider, value] of Object.entries(incoming))
        merged[provider] = { ...merged[provider], ...value };
    return merged;
}
/** The activities that run a workflow's model calls on `provider`. */
export function createModelActivities(provider) {
    return {
        async invokeModel({ modelId, options }) {
            // The workflow's abort signal does not survive the activity boundary. Temporal's cancellation stands in.
            return await provider.languageModel(modelId).doGenerate({ ...options, abortSignal: Context.current().cancellationSignal });
        },
        /** Publishes each part of the stream to the workflow's stream, and returns the assembled result. */
        async invokeModelStreaming({ modelId, options, streamingTopic, eager }) {
            const context = Context.current();
            // Temporal delivers cancellation with the reply to a heartbeat. A heartbeat per part alone would not see
            // a stop while the provider still processes the prompt.
            const heartbeat = setInterval(() => context.heartbeat(), HEARTBEAT_INTERVAL_MS);
            try {
                const env_1 = { stack: [], error: void 0, hasError: false };
                try {
                    const stream = __addDisposableResource(env_1, WorkflowStreamClient.fromWithinActivity({ batchInterval: "100 milliseconds" }), true);
                    const events = stream.topic(streamingTopic);
                    // A retry streams the step again from its start. Readers drop what the earlier attempts streamed.
                    if (context.info.attempt > 1)
                        events.publish(encoder.encode(JSON.stringify({ type: MODEL_RESTART })));
                    const streamed = await provider.languageModel(modelId).doStream({ ...options, abortSignal: context.cancellationSignal });
                    const content = [];
                    const warnings = [];
                    let finishReason = { unified: "other", raw: undefined };
                    let usage = {
                        inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
                        outputTokens: { total: undefined, text: undefined, reasoning: undefined },
                    };
                    let response;
                    let finished = false;
                    let failure;
                    let signaledEager = false;
                    const signalPromises = [];
                    const text = new Map();
                    const textMetadata = new Map();
                    const noteText = (part) => textMetadata.set(part.id, mergeMetadata(textMetadata.get(part.id), part.providerMetadata));
                    const reasoning = new Map();
                    // A provider can put a reasoning block's metadata on any of its parts. Anthropic sends the thinking
                    // signature on a delta and redacted data on the start, and nothing on the end. The next call needs both
                    // to replay the block.
                    const reasoningMetadata = new Map();
                    const noteReasoning = (part) => reasoningMetadata.set(part.id, mergeMetadata(reasoningMetadata.get(part.id), part.providerMetadata));
                    try {
                        for await (const part of streamed.stream) {
                            context.heartbeat();
                            events.publish(encoder.encode(JSON.stringify(part)));
                            switch (part.type) {
                                case "stream-start":
                                    warnings.push(...part.warnings);
                                    break;
                                case "text-start":
                                    text.set(part.id, "");
                                    noteText(part);
                                    break;
                                case "text-delta":
                                    text.set(part.id, (text.get(part.id) ?? "") + part.delta);
                                    noteText(part);
                                    break;
                                case "text-end": {
                                    noteText(part);
                                    const providerMetadata = textMetadata.get(part.id);
                                    content.push({
                                        type: "text",
                                        text: text.get(part.id) ?? "",
                                        ...(providerMetadata !== undefined && { providerMetadata }),
                                    });
                                    text.delete(part.id);
                                    textMetadata.delete(part.id);
                                    break;
                                }
                                case "reasoning-start":
                                    reasoning.set(part.id, "");
                                    noteReasoning(part);
                                    break;
                                case "reasoning-delta":
                                    reasoning.set(part.id, (reasoning.get(part.id) ?? "") + part.delta);
                                    noteReasoning(part);
                                    break;
                                case "reasoning-end":
                                    noteReasoning(part);
                                    content.push({
                                        type: "reasoning",
                                        text: reasoning.get(part.id) ?? "",
                                        providerMetadata: reasoningMetadata.get(part.id),
                                    });
                                    reasoning.delete(part.id);
                                    reasoningMetadata.delete(part.id);
                                    break;
                                case "response-metadata":
                                    response = { id: part.id, timestamp: part.timestamp, modelId: part.modelId };
                                    break;
                                case "finish":
                                    finishReason = part.finishReason;
                                    usage = part.usage;
                                    finished = true;
                                    break;
                                case "error":
                                    failure = { error: part.error };
                                    break;
                                case "tool-call":
                                    if (eager !== undefined && part.providerExecuted !== true) {
                                        const execution = context.info.workflowExecution;
                                        if (execution !== undefined) {
                                            try {
                                                const signal = {
                                                    stepId: eager.stepId,
                                                    attempt: context.info.attempt,
                                                    toolCallId: part.toolCallId,
                                                    toolName: part.toolName,
                                                    input: part.input,
                                                };
                                                signaledEager = true;
                                                signalPromises.push(context.client.workflow
                                                    .getHandle(execution.workflowId, execution.runId)
                                                    .signal(EAGER_TOOL_CALL_SIGNAL, signal)
                                                    .catch(() => undefined));
                                            }
                                            catch {
                                                undefined;
                                            }
                                        }
                                    }
                                    content.push(part);
                                    break;
                                case "tool-result":
                                case "file":
                                case "source":
                                case "reasoning-file":
                                case "custom":
                                case "tool-approval-request":
                                    content.push(part);
                                    break;
                            }
                        }
                    }
                    catch (error) {
                        if (signalPromises.length > 0)
                            await Promise.allSettled(signalPromises);
                        if (signaledEager && !context.cancellationSignal.aborted) {
                            throw ApplicationFailure.nonRetryable(error instanceof Error ? error.message : String(error), "EagerStreamInterrupted");
                        }
                        throw error;
                    }
                    if (signalPromises.length > 0)
                        await Promise.allSettled(signalPromises);
                    // The error is untyped, so the retry policy decides, as it does for an error that `doGenerate` throws.
                    if (failure !== undefined) {
                        const message = `Model stream emitted an error part${finished ? "" : " and ended without a finish part"}: ${failure.error}`;
                        throw signaledEager
                            ? ApplicationFailure.nonRetryable(message, "EagerStreamInterrupted")
                            : ApplicationFailure.retryable(message);
                    }
                    return {
                        content,
                        finishReason,
                        usage,
                        warnings,
                        request: streamed.request,
                        response: response ? { ...response, ...streamed.response } : streamed.response,
                    };
                }
                catch (e_1) {
                    env_1.error = e_1;
                    env_1.hasError = true;
                }
                finally {
                    const result_1 = __disposeResources(env_1);
                    if (result_1)
                        await result_1;
                }
            }
            finally {
                clearInterval(heartbeat);
            }
        },
    };
}
const polyfills = fileURLToPath(new URL(`./polyfills-workflow.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url));
/**
 * Bundler options for every worker that loads `workflow.ts`. They put the Web API polyfills first in the
 * bundle, because `ai` reads `TransformStream` when it is evaluated and the workflow sandbox has none.
 */
export const workflowBundlerOptions = {
    webpackConfigHook: (config) => {
        if (!Array.isArray(config.entry)) {
            throw new Error("teve cannot bundle its workflows: `@temporalio/worker` gave webpack an `entry` that is not an array. " +
                "Change `workflowBundlerOptions` in `src/model-activity.ts` so that the polyfills are still the first entry.");
        }
        return { ...config, entry: [polyfills, ...config.entry] };
    },
};
