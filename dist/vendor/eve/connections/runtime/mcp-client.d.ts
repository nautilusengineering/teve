import type { MCPClient } from "@ai-sdk/mcp";
import type { ResolvedConnectionDefinition } from "../../../../connections/shims/eve.js";
import type { McpToolCatalogCache } from "../../../../connections/shims/eve.js";
import type { ConnectionClient, ConnectionToolExecuteOptions, ConnectionToolMetadata } from "../../shared/connection-types.js";
export declare class McpConnectionClient implements ConnectionClient {
    #private;
    readonly eventActions: ConnectionClient["eventActions"];
    constructor(connection: ResolvedConnectionDefinition, options?: {
        readonly catalogCache?: McpToolCatalogCache;
    });
    get reusable(): boolean;
    get toolMetadataFromCache(): boolean;
    get canRefreshConnection(): boolean;
    hasConnection(connection: ResolvedConnectionDefinition): boolean;
    setConnection(connection: ResolvedConnectionDefinition): void;
    connect(): Promise<MCPClient>;
    getToolMetadata(options?: {
        readonly refresh?: boolean;
    }): Promise<readonly ConnectionToolMetadata[]>;
    invalidateToolMetadata(): Promise<void>;
    executeTool(toolName: string, args: unknown, options: ConnectionToolExecuteOptions): Promise<unknown>;
    close(): Promise<void>;
}
export declare const MCP_RESPONSE_PARSE_ERROR_MESSAGE = "Failed to parse server response";
export declare function isMcpAuthRequiredError(error: unknown): boolean;
export declare const MCP_WWW_AUTHENTICATE_META_KEY = "mcp/www_authenticate";
export declare function isMcpAuthChallengeResult(result: unknown): boolean;
export declare function resolveHeaders(connection: ResolvedConnectionDefinition): Promise<Record<string, string>>;
