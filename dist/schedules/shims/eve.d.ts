import type { Client } from "@temporalio/client";
import type { Channel, Delivery, InferReceiveTarget, Runtime, SessionAuthContext, SessionSendOptions } from "../../channels/shims/channel.js";
import { ContextKey } from "../../vendor/eve/context/key.js";
import type { ScheduleDelivery, ScheduleProviderContext } from "../../vendor/eve/schedules/provider-types.js";
import type { ScheduleScopeValue } from "../../vendor/eve/schedules/subscription.js";
import type { ExactDefinition } from "../../vendor/eve/definitions/authoring/exact.js";
import type { MessageContent } from "../../vendor/eve/shared/message-content.js";
import type { GenericScheduleDefinition, GenericScheduleDefinitionFields, GenericScheduleRunHandler } from "../../vendor/eve/definitions/authoring/schedule-definition.js";
import { temporalScheduleProvider } from "../temporal.js";
export interface ScheduleHost {
    readonly client: Client;
    readonly taskQueue: string;
    readonly agent: string;
    deliver(input: {
        collection: string;
        namespace: string;
        delivery: ScheduleDelivery;
    }): Promise<void>;
}
export declare const ScheduleHostKey: ContextKey<ScheduleHost>;
export declare function createScheduleProviderContext(input: {
    readonly abortSignal: AbortSignal;
    readonly application: string;
    readonly collection: string;
    readonly namespace?: string;
    readonly operationId: string;
    readonly scope: ScheduleScopeValue;
    readonly bundle?: unknown;
    readonly definition?: unknown;
    readonly runtime?: unknown;
}): ScheduleProviderContext;
export declare const requireCompiledBundle: (_context: unknown) => {
    readonly compiledArtifactsSource: undefined;
};
export declare const installedDurableHost: () => {
    createRuntime(input: unknown): never;
} | undefined;
export declare const installedInProcessRuntime: () => Runtime | undefined;
export declare const activeSessionRuntime: (_input: {
    readonly compiledArtifactsSource: undefined;
}) => Runtime;
export declare const vercelScheduleProvider: typeof temporalScheduleProvider;
export type ChannelReference<_TContext = unknown> = Channel<any, any, any>;
export type { InferReceiveTarget, TypedReceiveTarget } from "../../channels/shims/channel.js";
export type ScheduleToFn = <TChannel extends ChannelReference>(channel: TChannel, target: InferReceiveTarget<TChannel>) => {
    send(message: MessageContent, options: SessionSendOptions & {
        readonly auth: SessionAuthContext | null;
    }): Promise<Delivery>;
};
export interface ScheduleHandlerArgs {
    readonly to: ScheduleToFn;
    readonly waitUntil: (task: Promise<unknown>) => void;
    readonly appAuth: SessionAuthContext;
}
export type ScheduleRunHandler = GenericScheduleRunHandler<ScheduleHandlerArgs>;
export type ScheduleDefinition = GenericScheduleDefinition<ScheduleHandlerArgs>;
export declare function defineSchedule<TSchedule extends ScheduleDefinition>(definition: ExactDefinition<TSchedule, GenericScheduleDefinitionFields<ScheduleHandlerArgs>>): TSchedule;
export type { AgentPromptCacheDefinition, AnthropicPromptCacheTtl } from "../../prompt-cache.js";
export type PublicAgentStaticModelDefinition = unknown;
export type AgentToolExposure = boolean | "deferred";
export type Approval = never;
export type ApprovalContext = never;
export type ApprovalStatus = never;
export type ApprovalResponseContext = never;
export type ApprovalResponseDecision = never;
export { expectObjectRecord, expectOnlyKnownKeys } from "../../shared.js";
export declare function expectAgentToolExposure(value: unknown, message: string): AgentToolExposure;
