import { McpConnectionClient } from "./mcp-client.js";
import type { McpToolCatalogCache } from "../../../../connections/shims/eve.js";
import type { ResolvedConnectionDefinition } from "../../../../connections/shims/eve.js";
export declare class McpClientPool {
    #private;
    constructor(options?: {
        readonly idleMs?: number;
        readonly maxIdleClients?: number;
        readonly now?: () => number;
    });
    get size(): number;
    acquire(scope: string, connection: ResolvedConnectionDefinition, options?: {
        readonly catalogCache?: McpToolCatalogCache;
        readonly key?: string;
    }): McpConnectionClient;
    release(client: McpConnectionClient, options?: {
        readonly discard?: boolean;
    }): Promise<void>;
    closeIdle(): Promise<void>;
}
export declare const mcpClientPool: McpClientPool;
