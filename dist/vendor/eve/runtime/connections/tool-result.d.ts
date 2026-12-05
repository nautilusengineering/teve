import type { ToolModelOutput } from "../../../../sandbox/shims/tools.js";
import type { ConnectionToolMetadata } from "../../shared/connection-types.js";
export type ConnectionToolResult = {
    readonly ok: true;
    readonly value: unknown;
} | {
    readonly ok: false;
    readonly error: string;
};
type McpContentBlock = Record<string, unknown> & {
    readonly type: string;
};
export declare function toConnectionToolResult(protocol: "mcp" | "openapi", tool: ConnectionToolMetadata, raw: unknown): ConnectionToolResult;
export declare function connectionToolModelOutput(output: unknown): ToolModelOutput;
export declare function isMcpContentBlockList(value: unknown): value is McpContentBlock[];
export {};
