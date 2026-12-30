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
import { addTokenUsage, providerCosts, readTokenUsage } from "./session-budget.js";
// Adapted from `src/activities.ts` of `@temporalio/ai-sdk` 1.24.0 (MIT, see NOTICE).
import { fileURLToPath } from "node:url";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { isContextOverflow, MODEL_CONTEXT_OVERFLOW } from "./context-overflow.js";
import { MAX_MODEL_STREAM_ATTEMPTS, modelRetryDelay, nextModelRetry, readModelRetryState, retryDetails, transientModelError, } from "./model-retry.js";
import { providerAttempt, providerRejection, withoutImages } from "./tools/provider-tools.js";
import { readHttpStatus } from "./vendor/eve/shared/error-status.js";
import { isObject } from "./vendor/eve/shared/guards.js";
import { MODEL_RESTART } from "./types.js";
export const MODEL_HEARTBEAT_INTERVAL_MS = 2_000;
const FIRST_CHUNK_TIMEOUT_MS = 4 * 60_000;
const OUTPUT_TIMEOUT_MS = 6 * 60_000;
const STALL_MESSAGE = "The model stopped responding. Please try again.";
const encoder = new TextEncoder();
export class CredentialModelExpired extends Error {
    state;
    constructor(state) {
        super("The model credential expired.");
        this.state = state;
    }
}
function modelStreamGuard(credential, publish) {
    const check = (value) => {
        if (credential !== undefined && !credential.safeOutput(value)) {
            throw ApplicationFailure.nonRetryable("Unsafe credentialed model output.", "UnsafeModelOutput");
        }
    };
    const withheld = new Map();
    const visible = (part) => {
        if (credential === undefined)
            return publish(part);
        check(part);
        switch (part.type) {
            case "text-delta":
            case "reasoning-delta":
            case "tool-input-delta": {
                const key = `${part.type}:${part.id}`;
                const previous = withheld.get(key);
                const joined = (previous?.delta ?? "") + part.delta;
                check(joined);
                const length = credential.pendingSecretSuffix(joined);
                const delta = length === 0 ? joined : joined.slice(0, -length);
                if (length === 0)
                    withheld.delete(key);
                else
                    withheld.set(key, { type: part.type, id: part.id, delta: joined.slice(-length) });
                if (delta !== "" || part.delta === "")
                    publish({ ...part, delta });
                return;
            }
            case "text-end":
            case "reasoning-end":
            case "tool-input-end": {
                const key = `${part.type.slice(0, -3)}delta:${part.id}`;
                const pending = withheld.get(key);
                if (pending !== undefined) {
                    publish(pending);
                    withheld.delete(key);
                }
                break;
            }
        }
        publish(part);
    };
    return { check, visible, flush: () => { for (const pending of withheld.values())
            publish(pending); } };
}
function retryEmptyResponse(options, nudge) {
    if (nudge === undefined)
        return options;
    const isLength = nudge.reason === "length";
    const toolList = nudge.truncatedToolNames?.join(", ");
    let instruction;
    if (isLength && toolList) {
        instruction = `Your previous step hit the single-step output length limit while generating a tool call (${toolList}), so that call was truncated and not executed. Split the work into smaller modular files or write a compact skeleton first and append incrementally in smaller tool calls.`;
    }
    else if (isLength) {
        instruction = "Your previous step hit the single-step output length limit before emitting a tool call or reply. Keep your reasoning concise and split any large writes or outputs into smaller incremental steps.";
    }
    else {
        instruction = "Your previous reply was empty and was not delivered. Continue the current user request. Reuse completed results when they satisfy the request. If existing results are stale or insufficient, use the appropriate read tools to get fresh results.";
    }
    const text = instruction + " Do not repeat writes or other side effects that already completed. Do not mention this notice.";
    const prompt = options.prompt.slice();
    const lastAssistant = prompt.at(-1)?.role === "tool" ? prompt.findLast((message) => message.role === "assistant") : undefined;
    if (lastAssistant?.content.some((part) => part.type === "tool-call" && part.providerExecuted)) {
        prompt.unshift({ role: "system", content: text });
    }
    else {
        prompt.push({ role: "user", content: [{ type: "text", text }] });
    }
    return { ...options, prompt, ...(isLength && { reasoning: "low" }) };
}
function isModelOutput(part) {
    if (part.type === "text-delta" || part.type === "reasoning-delta" || part.type === "tool-input-delta") {
        return part.delta.length > 0;
    }
    return part.type === "file" || part.type === "reasoning-file" || part.type === "tool-call";
}
async function consumeModelStream(context, model, options, accept) {
    const deadline = new AbortController();
    const abortSignal = AbortSignal.any([context.cancellationSignal, deadline.signal]);
    const stalled = Promise.withResolvers();
    const expire = () => {
        const error = new DOMException(STALL_MESSAGE, "TimeoutError");
        stalled.reject(error);
        deadline.abort(error);
    };
    let timer = setTimeout(expire, FIRST_CHUNK_TIMEOUT_MS);
    const read = async () => {
        abortSignal.throwIfAborted();
        const streamed = await model.doStream({ ...options, abortSignal });
        const sink = new WritableStream({
            write(part) {
                abortSignal.throwIfAborted();
                if (isModelOutput(part)) {
                    clearTimeout(timer);
                    timer = setTimeout(expire, OUTPUT_TIMEOUT_MS);
                }
                accept(part);
            },
        });
        await streamed.stream.pipeTo(sink, { signal: abortSignal });
        return streamed;
    };
    try {
        return await Promise.race([read(), context.cancelled, stalled.promise]);
    }
    catch (error) {
        context.cancellationSignal.throwIfAborted();
        if (!deadline.signal.aborted)
            throw error;
        throw ApplicationFailure.create({
            message: STALL_MESSAGE,
            type: "ModelStreamStalledError",
        });
    }
    finally {
        clearTimeout(timer);
    }
}
class EmptyModelResponse extends Error {
    nudge;
    constructor(message, nudge) {
        super(message);
        this.nudge = nudge;
    }
}
async function runModelAttempt(args, streaming, invoke, credential) {
    const context = Context.current();
    const { attempt, heartbeatDetails } = context.info;
    const resumed = attempt > 1 ? readModelRetryState(heartbeatDetails, attempt) : undefined;
    const checkpoint = resumed?.state ?? args.retryState;
    if ((attempt > 1 && resumed === undefined) || (checkpoint?.calls ?? 0) >= MAX_MODEL_STREAM_ATTEMPTS) {
        throw ApplicationFailure.nonRetryable("The previous model attempt could not be safely retried.", "UnconfirmedModelAttempt");
    }
    const state = {
        ...(checkpoint ?? { emptyRetries: 0, transientRetries: 0 }),
        calls: (checkpoint?.calls ?? 0) + 1,
        adjustment: checkpoint?.adjustment ?? args.adjustment,
    };
    const progress = { providerTool: false, output: false, reset: resumed?.reset ?? false };
    const scoped = { state, initial: args.adjustment };
    const heartbeat = setInterval(() => context.heartbeat(heartbeatDetails), MODEL_HEARTBEAT_INTERVAL_MS);
    const cap = state.adjustment?.maxOutputTokens;
    const options = retryEmptyResponse(cap === undefined ? args.options : {
        ...args.options,
        maxOutputTokens: Math.min(cap, args.options.maxOutputTokens ?? cap),
    }, state.nudge);
    try {
        const result = await providerAttempt.run(scoped, () => invoke(context, options, state, progress));
        if (result == null)
            throw ApplicationFailure.nonRetryable("Received undefined response from model activity.", "InvalidModelResponse");
        return {
            ...result,
            ...(state.spentUsage !== undefined && { spentUsage: state.spentUsage }),
            ...(state.adjustment !== undefined && { adjustment: state.adjustment }),
            ...(progress.providerTool && { providerToolMayHaveRun: true }),
        };
    }
    catch (error) {
        if (context.cancellationSignal.aborted)
            throw error;
        if (progress.output)
            state.sawOutput = true;
        if (progress.usage !== undefined) {
            state.spentUsage = state.spentUsage === undefined ? progress.usage : addTokenUsage(state.spentUsage, progress.usage);
        }
        const done = (message, type) => ApplicationFailure.nonRetryable(message, type, retryDetails(state));
        const refused = () => {
            const statusCode = readHttpStatus(error);
            const errorClass = isObject(error) && typeof error.name === "string" &&
                /^[A-Za-z][A-Za-z0-9_.$]{0,79}$/u.test(error.name) && credential?.safeOutput(error.name) ? error.name : undefined;
            let retryAfterMs;
            if (isObject(error) && isObject(error.responseHeaders)) {
                const header = Object.entries(error.responseHeaders).find(([key]) => key.toLowerCase() === "retry-after")?.[1];
                if (typeof header === "string" && header.trim() && Number.isFinite(Number(header))) {
                    retryAfterMs = Math.max(0, Math.min(30_000, Math.ceil(Number(header) * 1000)));
                }
            }
            return ApplicationFailure.nonRetryable("The credentialed model call failed.", "MODEL_CALL_FAILED", { statusCode, errorClass, retryAfterMs }, retryDetails(state));
        };
        if (progress.providerTool) {
            throw done("The model stream failed after a provider tool may have run.", "IncompleteProviderTool");
        }
        if (credential !== undefined && readHttpStatus(error) === 401)
            throw new CredentialModelExpired(state);
        if (isContextOverflow(error)) {
            throw done("The request exceeds the model's context window.", streaming && !state.sawOutput ? MODEL_CONTEXT_OVERFLOW : "ModelContextLimit");
        }
        let reason;
        let message = typeof error === "string" ? error : isObject(error) && typeof error.message === "string"
            ? error.message : "The model call failed.";
        let type = error instanceof ApplicationFailure ? error.type ?? "ModelCallError"
            : error instanceof Error ? error.constructor.name : "ModelCallError";
        if (error instanceof EmptyModelResponse) {
            type = "EmptyModelResponse";
            reason = { kind: "empty", nudge: error.nudge };
        }
        else if (!(error instanceof ApplicationFailure && error.nonRetryable)) {
            reason = transientModelError(error);
            const rejected = reason === undefined ? providerRejection(error) : undefined;
            const request = scoped.request ?? options;
            if (rejected !== undefined) {
                type = rejected === "search" ? "ProviderWebSearchRejected" : "ProviderRequestRejected";
                message = rejected === "search" ? "The model provider rejected web search."
                    : rejected === "image" ? "The model provider rejected image input."
                        : "The model provider rejected the output token limit.";
                if (!state.sawOutput) {
                    if (rejected === "image" && withoutImages(request) !== undefined)
                        reason = { kind: "image" };
                    else if (rejected === "search" && request.tools?.some((tool) => tool.type === "provider" && tool.name === "web_search")) {
                        reason = { kind: "search" };
                    }
                    else if (typeof rejected === "number" && request.maxOutputTokens !== undefined && rejected < request.maxOutputTokens) {
                        reason = { kind: "cap", maxOutputTokens: rejected };
                    }
                }
            }
        }
        const next = reason === undefined ? undefined : nextModelRetry(state, reason);
        if (reason === undefined || next === undefined) {
            throw credential === undefined ? done(message, type) : refused();
        }
        clearInterval(heartbeat);
        const reset = reason.kind === "empty" || reason.kind === "transient";
        context.heartbeat({ attempt: attempt + 1, state: next, ...(!reset && { reset: false }) });
        throw ApplicationFailure.create({
            message: credential === undefined ? message : "The credentialed model call failed.",
            type: credential === undefined ? type : "MODEL_CALL_FAILED",
            ...(credential !== undefined && { details: [retryDetails(next)] }),
            nextRetryDelay: reason.kind === "transient" ? modelRetryDelay(error, next.transientRetries) : 1,
        });
    }
    finally {
        clearInterval(heartbeat);
    }
}
function mergeMetadata(existing, incoming) {
    if (incoming === undefined)
        return existing;
    const merged = { ...existing };
    for (const [provider, value] of Object.entries(incoming))
        merged[provider] = { ...merged[provider], ...value };
    return merged;
}
/** The activities that run a workflow's model calls on `provider`. */
export function createModelActivities(provider, credential) {
    return {
        async invokeModel(args) {
            return runModelAttempt(args, false, (context, options) => Promise.resolve(provider.languageModel(args.modelId).doGenerate({ ...options, abortSignal: context.cancellationSignal })).then((result) => {
                if (credential === undefined || result == null)
                    return result;
                const { content, structuredOutputText, finishReason, usage, warnings, providerMetadata, response } = result;
                const safe = {
                    content, structuredOutputText, finishReason, usage, warnings, providerMetadata,
                    ...(response && { response: { id: response.id, timestamp: response.timestamp, modelId: response.modelId } }),
                };
                if (!credential.safeOutput(safe))
                    throw ApplicationFailure.nonRetryable("Unsafe credentialed model output.", "UnsafeModelOutput");
                return safe;
            }), credential);
        },
        async invokeModelStreaming(args) {
            const { modelId, streamingTopic, allowEmptyStop = true } = args;
            return runModelAttempt(args, true, async (context, options, retry, progress) => {
                const env_1 = { stack: [], error: void 0, hasError: false };
                try {
                    const stream = __addDisposableResource(env_1, WorkflowStreamClient.fromWithinActivity({ batchInterval: "100 milliseconds" }), true);
                    const events = stream.topic(streamingTopic);
                    // A retry streams the step again from its start. Readers drop what the earlier attempts streamed.
                    if (progress.reset || credential?.restart)
                        events.publish(encoder.encode(JSON.stringify({ type: MODEL_RESTART })));
                    const content = [];
                    const warnings = [];
                    let finishReason = { unified: "other", raw: undefined };
                    let usage = {
                        inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
                        outputTokens: { total: undefined, text: undefined, reasoning: undefined },
                    };
                    let response;
                    let finished = false;
                    let budgetCosts = {};
                    let failure;
                    const unfinishedTools = new Map();
                    const text = new Map();
                    const textMetadata = new Map();
                    const noteText = (part) => textMetadata.set(part.id, mergeMetadata(textMetadata.get(part.id), part.providerMetadata));
                    const reasoning = new Map();
                    // A provider can put a reasoning block's metadata on any of its parts. Anthropic sends the thinking
                    // signature on a delta and redacted data on the start, and nothing on the end. The next call needs both
                    // to replay the block.
                    const reasoningMetadata = new Map();
                    const noteReasoning = (part) => reasoningMetadata.set(part.id, mergeMetadata(reasoningMetadata.get(part.id), part.providerMetadata));
                    const prefix = [];
                    let publishing = false;
                    const { check, visible, flush } = modelStreamGuard(credential, (part) => events.publish(encoder.encode(JSON.stringify(part))));
                    const streamed = await consumeModelStream(context, provider.languageModel(modelId), options, (part) => {
                        if (credential !== undefined && part.type === "error")
                            throw part.error;
                        if (credential !== undefined && part.type === "raw")
                            return;
                        if (((part.type === "text-delta" || part.type === "reasoning-delta") && part.delta.trim() !== "") ||
                            part.type === "file" || part.type === "source" || part.type === "tool-call")
                            progress.output = true;
                        if (part.type === "error" && (isContextOverflow(part.error) || providerRejection(part.error) !== undefined)) {
                            throw part.error;
                        }
                        if (!publishing && prefix.length < 32 && (part.type === "text-start" || part.type === "reasoning-start" || part.type === "stream-start" ||
                            part.type === "response-metadata" || part.type === "raw")) {
                            prefix.push(part);
                        }
                        else {
                            for (const buffered of prefix.splice(0))
                                visible(buffered);
                            publishing = true;
                            visible(part);
                        }
                        switch (part.type) {
                            case "tool-input-start":
                                if (part.providerExecuted || options.tools?.some((tool) => tool.type === "provider" && tool.name === part.toolName)) {
                                    progress.providerTool = true;
                                }
                                if (options.tools?.some((tool) => tool.name === part.toolName)) {
                                    unfinishedTools.set(part.id, part.toolName);
                                }
                                break;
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
                                budgetCosts = providerCosts(part.providerMetadata);
                                progress.usage = readTokenUsage(usage, budgetCosts);
                                finished = true;
                                break;
                            case "error":
                                failure = { error: part.error };
                                break;
                            case "tool-call":
                            case "tool-result":
                                if (part.type === "tool-call")
                                    unfinishedTools.delete(part.toolCallId);
                                if (part.type === "tool-result" || part.providerExecuted)
                                    progress.providerTool = true;
                                content.push(part);
                                break;
                            case "file":
                            case "source":
                            case "reasoning-file":
                            case "custom":
                            case "tool-approval-request":
                                content.push(part);
                                break;
                        }
                    });
                    if (failure !== undefined) {
                        if (typeof failure.error === "string") {
                            throw new Error(`Model stream emitted an error part${finished ? "" : " and ended without a finish part"}: ${failure.error}`, { cause: { message: failure.error } });
                        }
                        throw failure.error;
                    }
                    const reason = finishReason.unified;
                    const usable = content.some((part) => part.type === "tool-call" || part.type === "tool-result" || part.type === "tool-approval-request" ||
                        part.type === "file" || (part.type === "text" && part.text.trim() !== ""));
                    if (!finished || (!usable && !(allowEmptyStop && reason === "stop"))) {
                        const message = finished ? `The model returned an empty response (${reason}).` : "The model stream ended without a finish part.";
                        const nudge = reason === "length"
                            ? { reason: "length", truncatedToolNames: [...new Set(unfinishedTools.values())].filter((name) => name.length <= 128).slice(0, 16) }
                            : { reason: "empty" };
                        throw new EmptyModelResponse(message, nudge);
                    }
                    const result = {
                        content,
                        finishReason,
                        usage,
                        ...(Object.keys(budgetCosts).length > 0 && { budgetCosts }),
                        warnings,
                        request: credential === undefined && retry.nudge === undefined && !retry.imageStripped && retry.adjustment === undefined ? streamed.request : undefined,
                        response: credential !== undefined ? response : response ? { ...response, ...streamed.response } : streamed.response,
                    };
                    check(result);
                    flush();
                    return result;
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
            }, credential);
        },
    };
}
export async function streamModel(model, options, streamingTopic, credential) {
    const context = Context.current();
    const heartbeat = credential === undefined ? setInterval(() => context.heartbeat(), MODEL_HEARTBEAT_INTERVAL_MS) : undefined;
    try {
        const env_2 = { stack: [], error: void 0, hasError: false };
        try {
            const stream = __addDisposableResource(env_2, WorkflowStreamClient.fromWithinActivity({ batchInterval: "100 milliseconds" }), true);
            const events = stream.topic(streamingTopic);
            // A retry streams the step again from its start. Readers drop what the earlier attempts streamed.
            if (context.info.attempt > 1 || credential?.restart)
                events.publish(encoder.encode(JSON.stringify({ type: MODEL_RESTART })));
            const { visible, check, flush } = modelStreamGuard(credential, (part) => events.publish(encoder.encode(JSON.stringify(part))));
            const streamed = await model().doStream({ ...options, abortSignal: context.cancellationSignal });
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
            const text = new Map();
            const textMetadata = new Map();
            const noteText = (part) => textMetadata.set(part.id, mergeMetadata(textMetadata.get(part.id), part.providerMetadata));
            const reasoning = new Map();
            // A provider can put a reasoning block's metadata on any of its parts. Anthropic sends the thinking
            // signature on a delta and redacted data on the start, and nothing on the end. The next call needs both
            // to replay the block.
            const reasoningMetadata = new Map();
            const noteReasoning = (part) => reasoningMetadata.set(part.id, mergeMetadata(reasoningMetadata.get(part.id), part.providerMetadata));
            for await (const part of streamed.stream) {
                context.heartbeat();
                if (credential !== undefined && part.type === "error")
                    throw part.error;
                if (credential !== undefined && part.type === "raw")
                    continue;
                visible(part);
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
            // The error is untyped, so the retry policy decides, as it does for an error that `doGenerate` throws.
            if (failure !== undefined) {
                throw ApplicationFailure.retryable(`Model stream emitted an error part${finished ? "" : " and ended without a finish part"}: ${failure.error}`);
            }
            if (credential !== undefined) {
                const result = { content, finishReason, usage, warnings, response };
                check(result);
                flush();
                return result;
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
        catch (e_2) {
            env_2.error = e_2;
            env_2.hasError = true;
        }
        finally {
            const result_2 = __disposeResources(env_2);
            if (result_2)
                await result_2;
        }
    }
    finally {
        if (heartbeat !== undefined)
            clearInterval(heartbeat);
    }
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
