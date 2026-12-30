import type { WorkerOptions } from "@temporalio/worker";
import type { wrapProvider } from "ai";
import { type ModelAdjustment, type ModelRetryState } from "./model-retry.js";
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
interface ModelActivityInput {
    modelId: string;
    options: ModelCall;
    adjustment?: ModelAdjustment;
    retryState?: ModelRetryState;
}
export type ModelActivityResult = ModelResult & {
    adjustment?: ModelAdjustment;
    providerToolMayHaveRun?: true;
};
export interface ModelActivities {
    invokeModel(args: ModelActivityInput): Promise<ModelActivityResult>;
    invokeModelStreaming(args: ModelActivityInput & {
        streamingTopic: string;
        allowEmptyStop?: boolean;
    }): Promise<ModelActivityResult>;
}
/** The activities that run a workflow's model calls on `provider`. */
export declare function createModelActivities(provider: ModelProvider): ModelActivities;
/**
 * Bundler options for every worker that loads `workflow.ts`. They put the Web API polyfills first in the
 * bundle, because `ai` reads `TransformStream` when it is evaluated and the workflow sandbox has none.
 */
export declare const workflowBundlerOptions: NonNullable<WorkerOptions["bundlerOptions"]>;
export {};
