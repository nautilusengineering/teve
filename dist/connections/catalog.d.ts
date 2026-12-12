import { type JsonSchema } from "../json-schema.js";
import type { ChannelDefinition } from "../channels/shims/channel.js";
import { type SubscriptionSource } from "../vendor/eve/execution/catalog/search.js";
import { CALL_TOOL_NAME, SEARCH_TOOL_NAME } from "./catalog-tools.js";
import type { ConnectionToolMetadata } from "../vendor/eve/shared/connection-types.js";
import type { ConnectionRegistry, HarnessToolDefinition, ResolvedConnectionDefinition } from "./shims/eve.js";
export { CALL_TOOL_NAME, SEARCH_TOOL_NAME };
export declare const CALL_TIMEOUT_MS: number;
export interface DeferredTools {
    readonly tools: readonly Pick<HarnessToolDefinition, "name" | "description" | "inputSchema">[];
    call(name: string, input: unknown): Promise<unknown>;
}
export declare function catalogToolManifests(reach?: {
    connections: boolean;
    deferred?: boolean;
    subscriptions?: readonly SubscriptionSource[];
}): {
    name: string;
    description: string;
    inputSchema: JsonSchema;
    readOnly?: true;
}[];
export declare function subscriptionSources(channels: ReadonlyMap<string, ChannelDefinition<any, any>>): SubscriptionSource[];
export declare function subscriptionIndex(sources: readonly SubscriptionSource[]): string;
/** Builds the system-prompt index of discoverable connection tools. */
export declare function connectionIndex(connections: readonly ResolvedConnectionDefinition[]): string;
export interface CatalogCall {
    readonly callId: string;
    readonly abortSignal: AbortSignal;
    readonly checkOperation?: (connection: ResolvedConnectionDefinition, tool: ConnectionToolMetadata) => unknown;
}
export declare function deferredToolIndex(groups: readonly {
    prefix: string;
    description?: string;
}[], unprefixedCount?: number): string;
export declare function runCatalogTool(registry: ConnectionRegistry, tool: string, input: unknown, call: CatalogCall, deferred?: DeferredTools, subscriptions?: readonly SubscriptionSource[]): Promise<unknown>;
