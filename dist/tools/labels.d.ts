import type { ToolDefinition } from "../define.js";
type Phase = "start" | "delta" | "complete";
export declare function toolLabels(definition: Pick<ToolDefinition, "label">, input: unknown, safe?: (value: unknown) => boolean, current?: string): (phase: Phase, output?: unknown) => string | undefined;
export {};
