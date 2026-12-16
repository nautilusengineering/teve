import type { CompactionContext } from "../../../shared/compaction-strategy.js";
export declare function assertThreshold(fraction: number): void;
export interface CompactionBudget {
    readonly target: number;
    readonly threshold: number;
}
export declare function thresholdTokens(window: number | undefined, fraction: number): number;
export declare function budgetAt(window: number | undefined, fraction: number): CompactionBudget;
export declare function budgetAgainstWindow(window: number): CompactionBudget;
export declare function belowThreshold(ctx: Pick<CompactionContext, "overflow" | "requested" | "tokens">, threshold: number, overheadTokens?: number): boolean;
export declare function assertFixedPartFits(input: {
    readonly fixedTokens: number;
    readonly threshold: number;
}): void;
export declare function historyBudget(budget: CompactionBudget, input: {
    readonly estimateRatio: number;
    readonly fixedTokens: number;
    readonly summaryRatio: number;
}): CompactionBudget;
