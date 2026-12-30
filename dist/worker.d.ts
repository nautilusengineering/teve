import type { ToolArtifactStorage } from "./tool-artifacts.js";
import { type Logger, type NativeConnection, Worker, type WorkerOptions } from "@temporalio/worker";
import { type ActivityOptions } from "./activities.js";
import { AgentRegistry } from "./loader.js";
import { type Model, type ModelProvider } from "./model-activity.js";
import { type DefinedModel } from "./model-credentials.js";
export { type ChannelHandler, type ChannelHandlerOptions, createChannelHandler } from "./channels/host.js";
export { emitToSubscriptionRoute } from "./subscriptions/client.js";
export { SessionLineageMismatchError, SubscriptionCapacityError, SubscriptionRevokedError } from "./subscriptions/types.js";
export { serveChannels } from "./channels/server.js";
export { connectionIndex } from "./connections/catalog.js";
export { createConnectionCallbackRoutes } from "./connections/callback-route.js";
export { AgentRegistry, loadConfig } from "./loader.js";
export { defineModel, type DefinedModel, type ModelDefinition } from "./model-credentials.js";
export { workflowBundlerOptions } from "./model-activity.js";
export { checkClaudeCredential } from "./claude-code/check.js";
export type { ClaudeApiCredential, ClaudeCredential, ClaudeCredentialCheck, ClaudeCredentialRequest, ClaudeCredentials, ClaudeLimitReport, ClaudeLimitWindow, ClaudePlanCredential, } from "./claude-code/credentials.js";
export { createDevScheduleRoutes } from "./schedules/dev-route.js";
export { type SyncedSchedules, type SyncSchedulesOptions, syncSchedules } from "./schedules/sync.js";
export { localToolArtifactStore } from "./local-tool-artifacts.js";
export { ArtifactBlobPreconditionError, blobToolArtifactStore, postgresToolArtifactStore, resolveToolArtifact, sandboxToolArtifactStore, verifyToolArtifactStore, } from "./tool-artifacts.js";
export type { ArtifactBlobBackend, ArtifactBlobDriver, ArtifactBlobObject, BlobToolArtifactStoreOptions, PostgresPoolLike, PostgresQueryClient, PostgresQueryResult, PostgresToolArtifactStoreOptions, PostgresTransactionClient, ResolvedArtifactSandbox, SandboxToolArtifactStoreOptions, ToolArtifact, ToolArtifactObject, ToolArtifactQuota, ToolArtifactStorage, ToolArtifactStore, VerifyToolArtifactStoreOptions, } from "./tool-artifacts.js";
export interface TeveWorkerOptions {
    root: string;
    toolArtifacts?: ToolArtifactStorage;
    connection: NativeConnection;
    namespace?: string;
    /** Overrides `taskQueue` from `teve.config.ts`. */
    taskQueue?: string;
    /** Overrides `provider` from `teve.config.ts`. */
    provider?: ModelProvider;
    modelCredentials?: readonly DefinedModel[];
    /**
     * Models of the worker's own, by ID, such as a model that a ChatGPT plan pays for. An ID that it returns
     * nothing for goes to `provider`, or to the AI Gateway.
     */
    models?: (modelId: string) => Model | undefined;
    /**
     * The context window of a model, in tokens. A session compacts by it. For an ID that it returns nothing for,
     * a worker with no `provider` reads the AI Gateway's list, and a worker with one knows no window.
     */
    contextWindow?: (modelId: string) => Promise<number | undefined> | number | undefined;
    /** Pass a registry to reload agents while the worker runs. One is created and loaded otherwise. */
    registry?: AgentRegistry;
    /**
     * Use the same data converter on workers and clients. External Storage allows larger carried
     * transcripts.
     */
    dataConverter?: WorkerOptions["dataConverter"];
    /**
     * How long a shutting-down worker lets running model and tool calls finish before it cancels them.
     * Default 0: they are cancelled at once. Match the time your host waits after asking the process to stop.
     */
    shutdownGraceTime?: WorkerOptions["shutdownGraceTime"];
    /**
     * Pre-built workflow bundle from `bundleTeveWorkflows` or `bundleWorkflowCode`. Avoids running webpack at worker startup.
     */
    workflowBundle?: WorkerOptions["workflowBundle"];
    claudeSdk?: ActivityOptions["claudeSdk"];
    /**
     * Chooses the Claude credential of each turn on the Claude Code harness,
     * and hears what Claude Code reports about the plan's limits. Default: the
     * credential in the worker's environment.
     */
    claudeCredentials?: ActivityOptions["claudeCredentials"];
}
export interface BundleTeveWorkflowsOptions {
    outputPath?: string;
    workflowsPath?: string;
    ignoreModules?: string[];
    logger?: Logger;
    payloadConverterPath?: string;
    failureConverterPath?: string;
    workflowInterceptorModules?: string[];
    webpackConfigHook?: NonNullable<WorkerOptions["bundlerOptions"]>["webpackConfigHook"];
}
export declare function bundleTeveWorkflows(options: BundleTeveWorkflowsOptions & {
    outputPath: string;
}): Promise<{
    codePath: string;
}>;
export declare function bundleTeveWorkflows(options?: BundleTeveWorkflowsOptions & {
    outputPath?: undefined;
}): Promise<{
    code: string;
}>;
/**
 * Creates a Temporal worker that serves every agent in a project. Call
 * `run()` on the result. Use this to host teve agents inside a worker process
 * you already deploy; `teve start` does the same from the command line.
 */
export declare function createTeveWorker(options: TeveWorkerOptions): Promise<Worker>;
