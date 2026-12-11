import { bindToolArtifactStorage } from "./sandbox-tool-artifacts.js";
import { toolMediaMiddleware } from "./tool-media-middleware.js";
import { fileURLToPath } from "node:url";
import { log } from "@temporalio/activity";
import { Worker } from "@temporalio/worker";
import { gateway, wrapProvider } from "ai";
import { createActivities } from "./activities.js";
import { fileMiddleware } from "./files.js";
import { AgentRegistry, loadConfig } from "./loader.js";
import { createModelActivities, workflowBundlerOptions } from "./model-activity.js";
import { gatewayContextWindow } from "./model-catalog.js";
import { modelCacheProfile } from "./prompt-cache.js";
import { refusalMiddleware } from "./refusal.js";
import { requestBodyMiddleware, takesKeepWarm } from "./request-body.js";
import { thinkingBindingMiddleware } from "./thinking-binding.js";
import { providerToolMiddleware } from "./tools/provider-tools.js";
import { CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES, DEFAULT_TASK_QUEUE } from "./types.js";
export { createChannelHandler } from "./channels/host.js";
export { emitToSubscriptionRoute } from "./subscriptions/client.js";
export { SessionLineageMismatchError, SubscriptionCapacityError, SubscriptionRevokedError } from "./subscriptions/types.js";
export { serveChannels } from "./channels/server.js";
export { connectionIndex } from "./connections/catalog.js";
export { createConnectionCallbackRoutes } from "./connections/callback-route.js";
export { AgentRegistry, loadConfig } from "./loader.js";
export { checkClaudeCredential } from "./claude-code/check.js";
export { createDevScheduleRoutes } from "./schedules/dev-route.js";
export { syncSchedules } from "./schedules/sync.js";
export { localToolArtifactStore } from "./local-tool-artifacts.js";
export { ArtifactBlobPreconditionError, blobToolArtifactStore, postgresToolArtifactStore, resolveToolArtifact, sandboxToolArtifactStore, verifyToolArtifactStore, } from "./tool-artifacts.js";
/**
 * Creates a Temporal worker that serves every agent in a project. Call
 * `run()` on the result. Use this to host teve agents inside a worker process
 * you already deploy; `teve start` does the same from the command line.
 */
export async function createTeveWorker(options) {
    const config = await loadConfig(options.root);
    const registry = options.registry ?? new AgentRegistry(options.root);
    if (!options.registry) {
        const errors = await registry.load();
        if (errors.length > 0)
            throw new Error(errors.join("\n"));
        await registry.prepareSandboxes();
    }
    const toolArtifacts = bindToolArtifactStorage(options.toolArtifacts ?? config.toolArtifacts, registry);
    const provider = options.provider ?? config.provider;
    const base = provider ?? gateway;
    const own = options.models;
    const models = own === undefined
        ? base
        : {
            specificationVersion: base.specificationVersion,
            languageModel: (modelId) => own(modelId) ?? base.languageModel(modelId),
            embeddingModel: (modelId) => base.embeddingModel(modelId),
            imageModel: (modelId) => base.imageModel(modelId),
        };
    const gatewayWindow = (modelId) => gatewayContextWindow(modelId, (reason) => log.warn("teve could not read the AI Gateway's list of models, so it does not know the context window.", {
        reason,
    }));
    const extension = import.meta.url.endsWith(".ts") ? "ts" : "js";
    return Worker.create({
        connection: options.connection,
        namespace: options.namespace ?? "default",
        taskQueue: options.taskQueue ?? config.taskQueue ?? DEFAULT_TASK_QUEUE,
        ...(options.dataConverter !== undefined ? { dataConverter: options.dataConverter } : {}),
        ...(options.shutdownGraceTime !== undefined ? { shutdownGraceTime: options.shutdownGraceTime } : {}),
        ...(options.workflowBundle !== undefined
            ? { workflowBundle: options.workflowBundle }
            : {
                workflowsPath: fileURLToPath(new URL(`./workflow.${extension}`, import.meta.url)),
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
                    let model;
                    try {
                        model = models.languageModel(modelId);
                    }
                    catch {
                        return undefined;
                    }
                    return modelCacheProfile(model, promptCache);
                },
                keepsWarm: (modelId) => {
                    try {
                        return takesKeepWarm(models.languageModel(modelId));
                    }
                    catch {
                        return false;
                    }
                },
                ...((options.contextWindow !== undefined || provider === undefined) && {
                    contextWindow: async (modelId) => (await options.contextWindow?.(modelId)) ?? (provider === undefined ? await gatewayWindow(modelId) : undefined),
                }),
                ...(options.claudeSdk !== undefined && { claudeSdk: options.claudeSdk }),
                ...(options.claudeCredentials !== undefined && { claudeCredentials: options.claudeCredentials }),
                ...(options.dataConverter?.externalStorage !== undefined && {
                    claudeTranscriptLimitBytes: CLAUDE_TRANSCRIPT_STORED_LIMIT_BYTES,
                }),
            }),
            ...createModelActivities(
            // Hydrate files before choosing provider tools. Request-body middleware must be closest to the provider.
            wrapProvider({
                provider: models,
                languageModelMiddleware: [
                    fileMiddleware(registry),
                    toolMediaMiddleware(toolArtifacts),
                    providerToolMiddleware(),
                    refusalMiddleware(),
                    thinkingBindingMiddleware(),
                    requestBodyMiddleware(),
                ],
            })),
        },
    });
}
