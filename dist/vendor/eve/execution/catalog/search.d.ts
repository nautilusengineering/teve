import type { HarnessToolDefinition } from "../../../../connections/shims/eve.js";
import type { ChannelEventCatalog } from "../../../../channels/shims/channel.js";
import type { ConnectionRegistry } from "../../../../connections/shims/eve.js";
import type { CatalogSkill } from "../../../../connections/shims/eve.js";
export interface SearchReach {
    readonly connections: boolean;
    readonly skills: boolean;
    readonly subscriptions?: boolean;
    readonly tools: boolean;
}
type SearchResult = {
    readonly description: string;
    readonly signature: string;
    readonly tool: string;
} | {
    readonly description: string;
    readonly path?: string;
    readonly skill: string;
} | {
    readonly description: string;
    readonly event: string;
    readonly signature: string;
    readonly source: string;
};
interface UnavailableConnection {
    readonly connection: string;
    readonly error: string;
}
interface UnavailableSource {
    readonly source: string;
    readonly error: string;
}
export interface SubscriptionSource {
    readonly channelName: string;
    readonly catalog: ChannelEventCatalog;
}
export interface SearchOutput {
    readonly results: readonly SearchResult[];
    readonly remaining: number;
    readonly searched: number;
    readonly unavailable?: readonly (UnavailableConnection | UnavailableSource)[];
}
export declare function createSearchTool(input: {
    readonly deferred: readonly HarnessToolDefinition[];
    readonly describe: (definition: HarnessToolDefinition) => string;
    readonly reach: SearchReach;
    readonly registry: ConnectionRegistry | undefined;
    readonly skills: readonly CatalogSkill[];
    readonly subscriptions: readonly SubscriptionSource[];
}): HarnessToolDefinition;
export {};
