import { type GrepToolInput, type GrepSearchResult as GrepToolOutput } from "../../execution/sandbox/grep-search.js";
import { type ToolDefinition } from "../../../../sandbox/shims/tools.js";
export type { GrepToolInput, GrepToolOutput };
/**
 * Input schema for the provided `grep` tool.
 */
export declare const GREP_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<GrepToolInput>;
/**
 * Output schema for the provided `grep` tool.
 */
export declare const GREP_OUTPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<GrepToolOutput>;
/**
 * Framework-owned executor that delegates to the default sandbox.
 */
export declare const grep: ToolDefinition<GrepToolInput, GrepToolOutput>;
export default grep;
