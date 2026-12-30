import { BASH_MAX_YIELD_SECONDS, BASH_YIELD_SECONDS, resolveBashYieldSeconds } from "../../sandbox/runtime/bash.js";
import { type ToolDefinition } from "../../../../sandbox/shims/tools.js";
export { BASH_MAX_YIELD_SECONDS, BASH_YIELD_SECONDS, resolveBashYieldSeconds };
/** Input to the provided `bash` tool: the command to run and how long to wait for it. */
export interface BashToolInput {
    command: string;
    /**
     * Seconds to wait. Explicit values up to 120 kill the command on expiry;
     * omitting it or passing > 120 waits up to 120s then continues in a background task.
     */
    timeout?: number;
}
/**
 * Output of the provided `bash` tool. Commands that finish in time or expire
 * under an explicit `timeout` up to 120s return `completed` (exit 124 on
 * timeout). Longer commands promote to a background task during a turn, or
 * return `running` with `pid` and `outputDirectory` outside a promotable turn.
 */
export type BashToolOutput = {
    status: "completed";
    exitCode: number;
    stderr: string;
    stdout: string;
    truncated: boolean;
} | {
    status: "running";
    pid: number;
    outputDirectory: string;
    message: string;
    stderr: string;
    stdout: string;
    truncated: boolean;
};
export interface BashToolOptions {
    readonly yieldSeconds?: number;
}
export declare const BASH_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<BashToolInput>;
export declare const BASH_OUTPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<BashToolOutput>;
export declare function createBashTool(options?: BashToolOptions): ToolDefinition<BashToolInput, BashToolOutput>;
/**
 * Framework-provided `bash` tool for running shell commands in the agent's sandbox.
 */
export declare const bash: ToolDefinition<BashToolInput, BashToolOutput>;
export default bash;
