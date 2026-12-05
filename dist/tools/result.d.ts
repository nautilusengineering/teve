import type { ToolDefinition } from "../define.js";
import type { ToolResultViews } from "../types.js";
import { type ToolModelOutputContext } from "../vendor/eve/tools/model-output.js";
export declare function isToolResultViews(output: unknown): output is ToolResultViews;
export declare function projectToolResult(definition: Pick<ToolDefinition, "toModelOutput">, output: unknown, context: Omit<ToolModelOutputContext, "defaultModelOutput">): Promise<ToolResultViews>;
/** Reserves space synchronously as each result arrives, in Temporal's recorded completion order. */
export declare function toolResultBudget(): (views: ToolResultViews, legacy?: boolean) => ToolResultViews;
