// Adapted from `src/activities.ts` of `@temporalio/ai-sdk` 1.24.0 (MIT, see NOTICE).
import { fileURLToPath } from "node:url";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import type { WorkerOptions } from "@temporalio/worker";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import type { wrapProvider } from "ai";
import { MODEL_RESTART } from "./types.js";

/** An AI SDK provider. It resolves a model ID to a model. */
export type ModelProvider = ReturnType<typeof wrapProvider>;
/** An AI SDK language model. */
export type Model = ReturnType<ModelProvider["languageModel"]>;
export type ModelCall = Parameters<Model["doGenerate"]>[0];
export type ModelResult = Awaited<ReturnType<Model["doGenerate"]>>;
export type ModelPart = Awaited<ReturnType<Model["doStream"]>>["stream"] extends ReadableStream<infer Part> ? Part : never;

type ProviderMetadata = NonNullable<Extract<ModelPart, { type: "reasoning-end" }>["providerMetadata"]>;

/**
 * Open sessions replay against these activity names, and a workflow of one release can call a worker of
 * another. Keep the names, the argument shapes, and the result shape.
 */
export interface ModelActivities {
  invokeModel(args: { modelId: string; options: ModelCall }): Promise<ModelResult>;
  invokeModelStreaming(args: { modelId: string; options: ModelCall; streamingTopic: string }): Promise<ModelResult>;
}

const HEARTBEAT_INTERVAL_MS = 2_000;
const FIRST_CHUNK_TIMEOUT_MS = 4 * 60_000;
const OUTPUT_TIMEOUT_MS = 6 * 60_000;
const STALL_MAX_ATTEMPTS = 2;
const STALL_MESSAGE = "The model stopped responding. Please try again.";
const encoder = new TextEncoder();

function isModelOutput(part: ModelPart) {
  if (part.type === "text-delta" || part.type === "reasoning-delta" || part.type === "tool-input-delta") {
    return part.delta.length > 0;
  }
  return part.type === "file" || part.type === "reasoning-file" || part.type === "tool-call";
}

async function consumeModelStream(context: Context, model: Model, options: ModelCall, accept: (part: ModelPart) => void) {
  const deadline = new AbortController();
  const abortSignal = AbortSignal.any([context.cancellationSignal, deadline.signal]);
  const stalled = Promise.withResolvers<never>();
  const expire = () => {
    const error = new DOMException(STALL_MESSAGE, "TimeoutError");
    stalled.reject(error);
    deadline.abort(error);
  };
  let timer = setTimeout(expire, FIRST_CHUNK_TIMEOUT_MS);
  const read = async () => {
    abortSignal.throwIfAborted();
    const streamed = await model.doStream({ ...options, abortSignal });
    const sink = new WritableStream<ModelPart>({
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
  } catch (error) {
    context.cancellationSignal.throwIfAborted();
    if (!deadline.signal.aborted) throw error;
    throw ApplicationFailure.create({
      message: STALL_MESSAGE,
      type: "ModelStreamStalledError",
      nonRetryable: context.info.attempt >= STALL_MAX_ATTEMPTS,
    });
  } finally {
    clearTimeout(timer);
  }
}

function mergeMetadata(existing: ProviderMetadata | undefined, incoming: ProviderMetadata | undefined) {
  if (incoming === undefined) return existing;
  const merged = { ...existing };
  for (const [provider, value] of Object.entries(incoming)) merged[provider] = { ...merged[provider], ...value };
  return merged;
}

/** The activities that run a workflow's model calls on `provider`. */
export function createModelActivities(provider: ModelProvider): ModelActivities {
  return {
    async invokeModel({ modelId, options }) {
      // The workflow's abort signal does not survive the activity boundary. Temporal's cancellation stands in.
      return await provider.languageModel(modelId).doGenerate({ ...options, abortSignal: Context.current().cancellationSignal });
    },

    /** Publishes each part of the stream to the workflow's stream, and returns the assembled result. */
    async invokeModelStreaming({ modelId, options, streamingTopic }) {
      const context = Context.current();
      // Temporal delivers cancellation with the reply to a heartbeat. A heartbeat per part alone would not see
      // a stop while the provider still processes the prompt.
      const heartbeat = setInterval(() => context.heartbeat(), HEARTBEAT_INTERVAL_MS);
      try {
        await using stream = WorkflowStreamClient.fromWithinActivity({ batchInterval: "100 milliseconds" });
        const events = stream.topic(streamingTopic);
        // A retry streams the step again from its start. Readers drop what the earlier attempts streamed.
        if (context.info.attempt > 1) events.publish(encoder.encode(JSON.stringify({ type: MODEL_RESTART })));

        const content: ModelResult["content"] = [];
        const warnings: ModelResult["warnings"] = [];
        let finishReason: ModelResult["finishReason"] = { unified: "other", raw: undefined };
        let usage: ModelResult["usage"] = {
          inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        };
        let response: Pick<NonNullable<ModelResult["response"]>, "id" | "timestamp" | "modelId"> | undefined;
        let finished = false;
        let failure: { error: unknown } | undefined;
        const text = new Map<string, string>();
        const textMetadata = new Map<string, ProviderMetadata | undefined>();
        const noteText = (part: { id: string; providerMetadata?: ProviderMetadata }) =>
          textMetadata.set(part.id, mergeMetadata(textMetadata.get(part.id), part.providerMetadata));
        const reasoning = new Map<string, string>();
        // A provider can put a reasoning block's metadata on any of its parts. Anthropic sends the thinking
        // signature on a delta and redacted data on the start, and nothing on the end. The next call needs both
        // to replay the block.
        const reasoningMetadata = new Map<string, ProviderMetadata | undefined>();
        const noteReasoning = (part: { id: string; providerMetadata?: ProviderMetadata }) =>
          reasoningMetadata.set(part.id, mergeMetadata(reasoningMetadata.get(part.id), part.providerMetadata));

        const streamed = await consumeModelStream(context, provider.languageModel(modelId), options, (part) => {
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
            case "tool-result":
            case "file":
            case "source":
            case "reasoning-file":
            case "custom":
            case "tool-approval-request":
              content.push(part);
              break;
          }
        });

        // The error is untyped, so the retry policy decides, as it does for an error that `doGenerate` throws.
        if (failure !== undefined) {
          throw ApplicationFailure.retryable(
            `Model stream emitted an error part${finished ? "" : " and ended without a finish part"}: ${failure.error}`
          );
        }

        return {
          content,
          finishReason,
          usage,
          warnings,
          request: streamed.request,
          response: response ? { ...response, ...streamed.response } : streamed.response,
        };
      } finally {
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
export const workflowBundlerOptions: NonNullable<WorkerOptions["bundlerOptions"]> = {
  webpackConfigHook: (config) => {
    if (!Array.isArray(config.entry)) {
      throw new Error(
        "teve cannot bundle its workflows: `@temporalio/worker` gave webpack an `entry` that is not an array. " +
          "Change `workflowBundlerOptions` in `src/model-activity.ts` so that the polyfills are still the first entry."
      );
    }
    return { ...config, entry: [polyfills, ...config.entry] };
  },
};
