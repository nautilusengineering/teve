import type { ToolArtifactStorage } from "./tool-artifacts.js";
import { bindToolArtifactStorage } from "./sandbox-tool-artifacts.js";
import { toolMediaMiddleware } from "./tool-media-middleware.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { log } from "@temporalio/activity";
import {
  bundleWorkflowCode,
  type Logger,
  type NativeConnection,
  Runtime,
  Worker,
  type WorkerOptions,
} from "@temporalio/worker";
import { gateway, wrapLanguageModel, wrapProvider } from "ai";
import { type ActivityOptions, createActivities } from "./activities.js";
import { closeIdleMcpClients } from "./connections/runtime.js";
import { fileMiddleware } from "./files.js";
import { AgentRegistry, loadConfig } from "./loader.js";
import { createModelActivities, type Model, type ModelProvider, workflowBundlerOptions } from "./model-activity.js";
import { credentialModels, type DefinedModel } from "./model-credentials.js";
import { gatewayContextWindow } from "./model-catalog.js";
import { modelCacheProfile } from "./prompt-cache.js";
import { setLogSink } from "./sandbox/shims/logging.js";
import { refusalMiddleware } from "./refusal.js";
import { requestBodyMiddleware, takesKeepWarm } from "./request-body.js";
import { thinkingBindingMiddleware } from "./thinking-binding.js";
import { providerToolMiddleware } from "./tools/provider-tools.js";
import { CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES, DEFAULT_TASK_QUEUE } from "./types.js";

setLogSink(() => Runtime.instance().logger);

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
export type {
  ClaudeApiCredential,
  ClaudeCredential,
  ClaudeCredentialCheck,
  ClaudeCredentialRequest,
  ClaudeCredentials,
  ClaudeLimitReport,
  ClaudeLimitWindow,
  ClaudePlanCredential,
} from "./claude-code/credentials.js";
export { createDevScheduleRoutes } from "./schedules/dev-route.js";
export { type SyncedSchedules, type SyncSchedulesOptions, syncSchedules } from "./schedules/sync.js";

export { localToolArtifactStore } from "./local-tool-artifacts.js";
export {
  ArtifactBlobPreconditionError,
  blobToolArtifactStore,
  postgresToolArtifactStore,
  resolveToolArtifact,
  sandboxToolArtifactStore,
  verifyToolArtifactStore,
} from "./tool-artifacts.js";
export type {
  ArtifactBlobBackend,
  ArtifactBlobDriver,
  ArtifactBlobObject,
  BlobToolArtifactStoreOptions,
  PostgresPoolLike,
  PostgresQueryClient,
  PostgresQueryResult,
  PostgresToolArtifactStoreOptions,
  PostgresTransactionClient,
  ResolvedArtifactSandbox,
  SandboxToolArtifactStoreOptions,
  ToolArtifact,
  ToolArtifactObject,
  ToolArtifactQuota,
  ToolArtifactStorage,
  ToolArtifactStore,
  VerifyToolArtifactStoreOptions,
} from "./tool-artifacts.js";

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

function defaultWorkflowsPath(): string {
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  return fileURLToPath(new URL(`./workflow.${extension}`, import.meta.url));
}

export async function bundleTeveWorkflows(
  options: BundleTeveWorkflowsOptions & { outputPath: string }
): Promise<{ codePath: string }>;
export async function bundleTeveWorkflows(
  options?: BundleTeveWorkflowsOptions & { outputPath?: undefined }
): Promise<{ code: string }>;
export async function bundleTeveWorkflows(
  options: BundleTeveWorkflowsOptions = {}
): Promise<{ codePath: string } | { code: string }> {
  const { outputPath, workflowsPath, webpackConfigHook, ...rest } = options;
  if (outputPath !== undefined && outputPath.trim() === "") {
    throw new Error("bundleTeveWorkflows: outputPath must be a non-empty file path.");
  }
  const baseHook = workflowBundlerOptions.webpackConfigHook;
  const combinedHook: BundleTeveWorkflowsOptions["webpackConfigHook"] =
    baseHook === undefined
      ? webpackConfigHook
      : webpackConfigHook === undefined
        ? baseHook
        : (config) => baseHook(webpackConfigHook(config));
  const bundle = await bundleWorkflowCode({
    ...workflowBundlerOptions,
    ...rest,
    workflowsPath: workflowsPath ?? defaultWorkflowsPath(),
    ...(combinedHook !== undefined ? { webpackConfigHook: combinedHook } : {}),
  });
  if (outputPath !== undefined) {
    const codePath = path.resolve(outputPath);
    await mkdir(path.dirname(codePath), { recursive: true });
    await writeFile(codePath, bundle.code, "utf8");
    return { codePath };
  }
  return { code: bundle.code };
}

/**
 * Creates a Temporal worker that serves every agent in a project. Call
 * `run()` on the result. Use this to host teve agents inside a worker process
 * you already deploy; `teve start` does the same from the command line.
 */
export async function createTeveWorker(options: TeveWorkerOptions): Promise<Worker> {
  const config = await loadConfig(options.root);
  const registry = options.registry ?? new AgentRegistry(options.root);
  if (!options.registry) {
    const errors = await registry.load();
    if (errors.length > 0) throw new Error(errors.join("\n"));
    await registry.prepareSandboxes();
  }

  const toolArtifacts = bindToolArtifactStorage(options.toolArtifacts ?? config.toolArtifacts, registry);
  const provider = options.provider ?? config.provider;
  const base = provider ?? gateway;
  const own = options.models;
  const models: ModelProvider =
    own === undefined
      ? base
      : {
          specificationVersion: base.specificationVersion,
          languageModel: (modelId) => own(modelId) ?? base.languageModel(modelId),
          embeddingModel: (modelId) => base.embeddingModel(modelId),
          imageModel: (modelId) => base.imageModel(modelId),
        };
  const gatewayWindow = (modelId: string) =>
    gatewayContextWindow(modelId, (reason) =>
      log.warn("teve could not read the AI Gateway's list of models, so it does not know the context window.", {
        reason,
      })
    );
  const credentials = credentialModels(options.modelCredentials);
  const middleware = [
    fileMiddleware(registry),
    toolMediaMiddleware(toolArtifacts),
    providerToolMiddleware(),
    refusalMiddleware(),
    thinkingBindingMiddleware(),
    requestBodyMiddleware(),
  ];
  const worker = await Worker.create({
    connection: options.connection,
    namespace: options.namespace ?? "default",
    taskQueue: options.taskQueue ?? config.taskQueue ?? DEFAULT_TASK_QUEUE,
    ...(options.dataConverter !== undefined ? { dataConverter: options.dataConverter } : {}),
    ...(options.shutdownGraceTime !== undefined ? { shutdownGraceTime: options.shutdownGraceTime } : {}),
    ...(options.workflowBundle !== undefined
      ? { workflowBundle: options.workflowBundle }
      : {
          workflowsPath: defaultWorkflowsPath(),
          bundlerOptions: workflowBundlerOptions,
        }),
    // Temporal delivers cancellation on heartbeat responses. Short throttle intervals keep model and tool
    // cancellation responsive.
    defaultHeartbeatThrottleInterval: "2 seconds",
    maxHeartbeatThrottleInterval: "2 seconds",
    activities: {
      ...createActivities(registry, {
        ...(toolArtifacts !== undefined && { toolArtifacts }),
        modelProfile: (modelId, promptCache) => {
          if (credentials.has(modelId)) return undefined;
          let model: ReturnType<NonNullable<typeof provider>["languageModel"]>;
          try {
            model = models.languageModel(modelId);
          } catch {
            return undefined;
          }
          return modelCacheProfile(model, promptCache);
        },
        keepsWarm: (modelId) => {
          if (credentials.has(modelId)) return false;
          try {
            return takesKeepWarm(models.languageModel(modelId));
          } catch {
            return false;
          }
        },
        ...((options.contextWindow !== undefined || provider === undefined) && {
          contextWindow: async (modelId: string) =>
            (await options.contextWindow?.(modelId)) ?? (provider === undefined ? await gatewayWindow(modelId) : undefined),
        }),
        ...(options.claudeSdk !== undefined && { claudeSdk: options.claudeSdk }),
        ...(options.claudeCredentials !== undefined && { claudeCredentials: options.claudeCredentials }),
        ...(options.dataConverter?.externalStorage !== undefined && {
          claudeTranscriptLimitBytes: CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES,
        }),
      }),
      ...createModelActivities(
        // Hydrate files before choosing provider tools. Request-body middleware must be closest to the provider.
        wrapProvider({ provider: models, languageModelMiddleware: middleware }),
        credentials,
        (model) => wrapLanguageModel({ model, middleware }),
      ),
    },
  });
  const run = worker.run.bind(worker);
  worker.run = async () => {
    try {
      return await run();
    } finally {
      await closeIdleMcpClients();
    }
  };
  return worker;
}
