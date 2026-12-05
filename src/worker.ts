import type { ToolArtifactStorage } from "./tool-artifacts.js";
import { toolMediaMiddleware } from "./tool-media-middleware.js";
import { fileURLToPath } from "node:url";
import { log } from "@temporalio/activity";
import { AiSdkPlugin, type AiSdkPluginOptions } from "@temporalio/ai-sdk";
import { type NativeConnection, Worker, type WorkerOptions } from "@temporalio/worker";
import { gateway, wrapProvider } from "ai";
import { type ActivityOptions, createActivities } from "./activities.js";
import { fileMiddleware } from "./files.js";
import { AgentRegistry, loadConfig } from "./loader.js";
import { gatewayContextWindow } from "./model-catalog.js";
import { pluginPatchProblem } from "./plugin-patch.js";
import { modelCacheProfile } from "./prompt-cache.js";
import { refusalMiddleware } from "./refusal.js";
import { requestBodyMiddleware, takesKeepWarm } from "./request-body.js";
import { providerToolMiddleware } from "./tools/provider-tools.js";
import { CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES, DEFAULT_TASK_QUEUE } from "./types.js";

export { type ChannelHandler, type ChannelHandlerOptions, createChannelHandler } from "./channels/host.js";
export { emitToSubscriptionRoute } from "./subscriptions/client.js";
export { SessionLineageMismatchError, SubscriptionCapacityError, SubscriptionRevokedError } from "./subscriptions/types.js";
export { serveChannels } from "./channels/server.js";
export { connectionIndex } from "./connections/catalog.js";
export { createConnectionCallbackRoutes } from "./connections/callback-route.js";
export { AgentRegistry, loadConfig } from "./loader.js";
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
export { resolveToolArtifact } from "./tool-artifacts.js";
export type { ToolArtifact, ToolArtifactObject, ToolArtifactQuota, ToolArtifactStorage, ToolArtifactStore } from "./tool-artifacts.js";

export interface TeveWorkerOptions {
  root: string;
  toolArtifacts?: ToolArtifactStorage;
  connection: NativeConnection;
  namespace?: string;
  /** Overrides `taskQueue` from `teve.config.ts`. */
  taskQueue?: string;
  /** Overrides `provider` from `teve.config.ts`. */
  provider?: AiSdkPluginOptions["modelProvider"];
  /**
   * Models of the worker's own, by ID, such as a model that a ChatGPT plan pays for. An ID that it returns
   * nothing for goes to `provider`, or to the AI Gateway.
   */
  models?: (modelId: string) => ReturnType<AiSdkPluginOptions["modelProvider"]["languageModel"]> | undefined;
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
  claudeSdk?: ActivityOptions["claudeSdk"];
  /**
   * Chooses the Claude credential of each turn on the Claude Code harness,
   * and hears what Claude Code reports about the plan's limits. Default: the
   * credential in the worker's environment.
   */
  claudeCredentials?: ActivityOptions["claudeCredentials"];
}

/**
 * Creates a Temporal worker that serves every agent in a project. Call
 * `run()` on the result. Use this to host teve agents inside a worker process
 * you already deploy; `teve start` does the same from the command line.
 */
export async function createTeveWorker(options: TeveWorkerOptions): Promise<Worker> {
  const unpatched = pluginPatchProblem();
  if (unpatched !== undefined) throw new Error(unpatched);

  const config = await loadConfig(options.root);
  const registry = options.registry ?? new AgentRegistry(options.root);
  if (!options.registry) {
    const errors = await registry.load();
    if (errors.length > 0) throw new Error(errors.join("\n"));
    await registry.prepareSandboxes();
  }

  const provider = options.provider ?? config.provider;
  const base = provider ?? gateway;
  const own = options.models;
  const models: AiSdkPluginOptions["modelProvider"] =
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
  const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
  return Worker.create({
    connection: options.connection,
    namespace: options.namespace ?? "default",
    taskQueue: options.taskQueue ?? config.taskQueue ?? DEFAULT_TASK_QUEUE,
    ...(options.dataConverter !== undefined ? { dataConverter: options.dataConverter } : {}),
    workflowsPath: fileURLToPath(new URL(`./workflow.${extension}`, import.meta.url)),
    // Temporal delivers cancellation on heartbeat responses. Short throttle intervals keep model and tool
    // cancellation responsive.
    defaultHeartbeatThrottleInterval: "2 seconds",
    maxHeartbeatThrottleInterval: "2 seconds",
    activities: createActivities(registry, {
      ...(options.toolArtifacts !== undefined && { toolArtifacts: options.toolArtifacts }),
      modelProfile: (modelId, promptCache) => {
        let model: ReturnType<NonNullable<typeof provider>["languageModel"]>;
        try {
          model = models.languageModel(modelId);
        } catch {
          return undefined;
        }
        return modelCacheProfile(model, promptCache);
      },
      keepsWarm: (modelId) => {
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
    plugins: [
      new AiSdkPlugin({
        // Hydrate files before choosing provider tools. Request-body middleware must be closest to the provider.
        modelProvider: wrapProvider({
          provider: models,
          languageModelMiddleware: [
            fileMiddleware(registry),
            toolMediaMiddleware(options.toolArtifacts),
            providerToolMiddleware(),
            refusalMiddleware(),
            requestBodyMiddleware(),
          ],
        }),
      }),
    ],
  });
}
