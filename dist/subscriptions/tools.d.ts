import type { ChannelDefinition } from "../channels/shims/channel.js";
import type { ToolDefinition } from "../define.js";
import { type PreparedSubscription, type PrepareSubscriptionInput } from "./types.js";
export declare const subscriptionToolSource: (name: string) => string;
export declare const subscriptionTools: readonly (readonly [string, ToolDefinition<unknown>])[];
export declare function prepareChannelSubscription(channels: ReadonlyMap<string, ChannelDefinition<any, any>>, { value, agent, sessionId, firstExecutionRunId, auth, operationId }: PrepareSubscriptionInput): Promise<PreparedSubscription>;
export declare function parseSubscriptionStop(value: unknown): string;
