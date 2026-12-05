import { type WorkflowExecuteToolDefinition } from "../../../../sandbox/shims/tools.js";
import { type InterruptedOutput } from "./interrupted.js";
/** Input to the `sleep` tool: how many seconds to wait. */
export interface SleepToolInput {
    seconds: number;
}
/**
 * Result of the `sleep` tool: the seconds waited, or an interruption when a new message ended the
 * wait early.
 */
export type SleepToolOutput = {
    waitedSeconds: number;
} | InterruptedOutput;
export declare const SLEEP_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<SleepToolInput>;
/**
 * Defines the opt-in durable `sleep` tool.
 *
 * Export it from `agent/tools/sleep.ts`:
 *
 * ```ts
 * import { sleep } from "eve/tools/sleep";
 *
 * export default sleep;
 * ```
 *
 * Each call runs as a durable workflow, so the wait does not hold an
 * application runtime open. A new message ends the wait early.
 */
export declare const sleep: WorkflowExecuteToolDefinition<SleepToolInput, SleepToolOutput>;
