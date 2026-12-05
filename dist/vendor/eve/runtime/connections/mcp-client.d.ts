import type { MCPClient } from "@ai-sdk/mcp";
import type { ResolvedConnectionDefinition } from "../../../../connections/shims/eve.js";
import type { ConnectionClient, ConnectionToolExecuteOptions, ConnectionToolMetadata, ToolFilterDefinition } from "../../shared/connection-types.js";
export declare class McpConnectionClient implements ConnectionClient {
    #private;
    readonly eventActions: ConnectionClient["eventActions"];
    constructor(connection: ResolvedConnectionDefinition);
    get reusable(): boolean;
    connect(): Promise<MCPClient>;
    getToolMetadata(): Promise<readonly ConnectionToolMetadata[]>;
    executeTool(toolName: string, args: unknown, options: ConnectionToolExecuteOptions): Promise<unknown>;
    close(): Promise<void>;
}
export declare function isMcpAuthRequiredError(error: unknown): boolean;
export declare const MCP_WWW_AUTHENTICATE_META_KEY = "mcp/www_authenticate";
export declare function isMcpAuthChallengeResult(result: unknown): boolean;
export declare function readHttpStatus(error: unknown): number | undefined;
export declare function passesToolFilter(names: readonly string[], filter: Readonly<ToolFilterDefinition> | undefined): boolean;
export declare function resolveHeaders(connection: ResolvedConnectionDefinition): Promise<Record<string, string>>;
