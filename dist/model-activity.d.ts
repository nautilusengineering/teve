import type { WorkerOptions } from "@temporalio/worker";
import type { wrapProvider } from "ai";
import type { SessionAuthContext } from "./channels/shims/channel.js";
/** An AI SDK provider. It resolves a model ID to a model. */
export type ModelProvider = ReturnType<typeof wrapProvider>;
/** An AI SDK language model. */
export type Model = ReturnType<ModelProvider["languageModel"]>;
export type ModelCall = Parameters<Model["doGenerate"]>[0];
export type ModelResult = Awaited<ReturnType<Model["doGenerate"]>>;
export type ModelPart = Awaited<ReturnType<Model["doStream"]>>["stream"] extends ReadableStream<infer Part> ? Part : never;
/**
 * Open sessions replay against these activity names, and a workflow of one release can call a worker of
 * another. Keep the names, the argument shapes, and the result shape.
 */
export interface ModelActivities {
    invokeModel(args: {
        modelId: string;
        caller?: SessionAuthContext;
        options: ModelCall;
    }): Promise<ModelResult>;
    invokeModelStreaming(args: {
        modelId: string;
        caller?: SessionAuthContext;
        options: ModelCall;
        streamingTopic: string;
    }): Promise<ModelResult>;
}
export declare const MODEL_HEARTBEAT_INTERVAL_MS = 2000;
/** The activities that run a workflow's model calls on `provider`. */
export declare function createModelActivities(provider: ModelProvider): ModelActivities;
export declare function streamModel(model: () => Model, options: ModelCall, streamingTopic: string, credential?: {
    safeOutput(value: unknown): boolean;
    pendingSecretSuffix(text: string): number;
    restart?: true;
}): Promise<ModelResult>;
/**
 * Bundler options for every worker that loads `workflow.ts`. They put the Web API polyfills first in the
 * bundle, because `ai` reads `TransformStream` when it is evaluated and the workflow sandbox has none.
 */
export declare const workflowBundlerOptions: NonNullable<WorkerOptions["bundlerOptions"]>;
