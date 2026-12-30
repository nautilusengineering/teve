import { type TokenUsage } from "./session-budget.js";
import type { WorkerOptions } from "@temporalio/worker";
import type { wrapProvider } from "ai";
import { type ModelAdjustment, type ModelRetryState } from "./model-retry.js";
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
interface ModelActivityInput {
    modelId: string;
    caller?: SessionAuthContext;
    options: ModelCall;
    adjustment?: ModelAdjustment;
    retryState?: ModelRetryState;
}
export type ModelActivityResult = ModelResult & {
    spentUsage?: TokenUsage;
    budgetCosts?: Pick<TokenUsage, "costUsd" | "marketCostUsd">;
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
export declare const MODEL_HEARTBEAT_INTERVAL_MS = 2000;
interface CredentialStreamGuard {
    safeOutput(value: unknown): boolean;
    pendingSecretSuffix(text: string): number;
    restart?: true;
}
export declare class CredentialModelExpired extends Error {
    readonly state: ModelRetryState;
    constructor(state: ModelRetryState);
}
/** The activities that run a workflow's model calls on `provider`. */
export declare function createModelActivities(provider: Pick<ModelProvider, "languageModel">, credential?: CredentialStreamGuard): ModelActivities;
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
export {};
