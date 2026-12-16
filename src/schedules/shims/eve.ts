import { createHash } from "node:crypto";
import type { Client } from "@temporalio/client";
import type {
  Channel,
  Delivery,
  InferReceiveTarget,
  Runtime,
  SessionAuthContext,
  SessionSendOptions,
} from "../../channels/shims/channel.js";
import { contextStorage } from "../../sandbox/shims/context.js";
import { ContextKey } from "../../vendor/eve/context/key.js";
import type { ScheduleDelivery, ScheduleProviderContext } from "../../vendor/eve/schedules/provider-types.js";
import type { ScheduleScopeValue } from "../../vendor/eve/schedules/subscription.js";
import type { ExactDefinition } from "../../vendor/eve/definitions/authoring/exact.js";
import type { MessageContent } from "../../vendor/eve/shared/message-content.js";
import type {
  GenericScheduleDefinition,
  GenericScheduleDefinitionFields,
  GenericScheduleRunHandler,
} from "../../vendor/eve/definitions/authoring/schedule-definition.js";
import { temporalScheduleProvider } from "../temporal.js";

export interface ScheduleHost {
  readonly client: Client;
  readonly taskQueue: string;
  readonly agent: string;
  deliver(input: { collection: string; namespace: string; delivery: ScheduleDelivery }): Promise<void>;
}

export const ScheduleHostKey = new ContextKey<ScheduleHost>("teve.scheduleHost");

/**
 * Copied from runtime/schedules/dispatch-occurrence.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
function deriveScheduleNamespace(application: string, collection: string, scope: ScheduleScopeValue): string {
  if (application.trim().length === 0) throw new Error("Schedule application must not be empty.");
  const digest = createHash("sha256")
    .update(JSON.stringify(["eve-schedule-namespace-v2", application, collection, scope]))
    .digest("base64url");
  return `eve-${digest}`;
}

export function createScheduleProviderContext(input: {
  readonly abortSignal: AbortSignal;
  readonly application: string;
  readonly collection: string;
  readonly namespace?: string;
  readonly operationId: string;
  readonly scope: ScheduleScopeValue;
  readonly bundle?: unknown;
  readonly definition?: unknown;
  readonly runtime?: unknown;
}): ScheduleProviderContext {
  const host = contextStorage.getStore()?.get(ScheduleHostKey);
  const namespace =
    input.namespace ?? deriveScheduleNamespace(host?.agent ?? input.application, input.collection, input.scope);
  return {
    abortSignal: input.abortSignal,
    collection: input.collection,
    namespace,
    operationId: input.operationId,
    target: {
      key: input.application,
      ...(host !== undefined && {
        deliver: (delivery: ScheduleDelivery) => host.deliver({ collection: input.collection, namespace, delivery }),
      }),
    },
  };
}

export const requireCompiledBundle = (_context: unknown): { readonly compiledArtifactsSource: undefined } => ({
  compiledArtifactsSource: undefined,
});

export const installedDurableHost = (): { createRuntime(input: unknown): never } | undefined => undefined;

export const installedInProcessRuntime = (): Runtime | undefined => undefined;

export const activeSessionRuntime = (_input: { readonly compiledArtifactsSource: undefined }): Runtime => {
  throw new Error("teve has no eve session runtime.");
};

export const vercelScheduleProvider = temporalScheduleProvider;

export type ChannelReference<_TContext = unknown> = Channel<any, any, any>;

export type { InferReceiveTarget, TypedReceiveTarget } from "../../channels/shims/channel.js";

export type ScheduleToFn = <TChannel extends ChannelReference>(
  channel: TChannel,
  target: InferReceiveTarget<TChannel>
) => {
  send(
    message: MessageContent,
    options: SessionSendOptions & { readonly auth: SessionAuthContext | null }
  ): Promise<Delivery>;
};

export interface ScheduleHandlerArgs {
  readonly to: ScheduleToFn;
  readonly waitUntil: (task: Promise<unknown>) => void;
  readonly appAuth: SessionAuthContext;
}

export type ScheduleRunHandler = GenericScheduleRunHandler<ScheduleHandlerArgs>;

export type ScheduleDefinition = GenericScheduleDefinition<ScheduleHandlerArgs>;

export function defineSchedule<TSchedule extends ScheduleDefinition>(
  definition: ExactDefinition<TSchedule, GenericScheduleDefinitionFields<ScheduleHandlerArgs>>
): TSchedule {
  return definition;
}

export type { AgentPromptCacheDefinition, AnthropicPromptCacheTtl } from "../../prompt-cache.js";

export type PublicAgentStaticModelDefinition = unknown;

export type AgentToolExposure = boolean | "deferred";

export type Approval = never;
export type ApprovalContext = never;
export type ApprovalStatus = never;
export type ApprovalResponseContext = never;
export type ApprovalResponseDecision = never;

// Authored-definition checks are adapted from internal/authored-module.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
export { expectObjectRecord, expectOnlyKnownKeys } from "../../shared.js";

export function expectAgentToolExposure(value: unknown, message: string): AgentToolExposure {
  if (value === "deferred") return value;
  if (typeof value !== "boolean") throw new Error(`${message} Expected "tool" to be true, false, or "deferred".`);
  return value;
}
