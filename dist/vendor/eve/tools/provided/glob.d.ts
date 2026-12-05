import { type ToolDefinition } from "../../../../sandbox/shims/tools.js";
/** Input to the provided `glob` tool: the pattern to match, where to search, and a result limit. */
export interface GlobToolInput {
    limit?: number;
    path?: string;
    pattern: string;
}
/**
 * Result of the provided `glob` tool: the matching paths, their count, the path searched, and
 * whether the list was truncated.
 */
export interface GlobToolOutput {
    content: string;
    count: number;
    path: string;
    truncated: boolean;
}
/**
 * Input schema for the provided `glob` tool.
 */
export declare const GLOB_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<GlobToolInput>;
/**
 * Output schema for the provided `glob` tool.
 */
export declare const GLOB_OUTPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<GlobToolOutput>;
/**
 * Framework-owned executor that delegates to the default sandbox.
 */
export declare const glob: ToolDefinition<GlobToolInput, GlobToolOutput>;
export default glob;
