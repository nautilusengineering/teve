// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/execution/compaction/strategies/budget.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { CompactionOverLimitError } from "../../../shared/compaction-over-limit-error.js";
const UNKNOWN_WINDOW_THRESHOLD = 100_000;
const TARGET_SHARE = 0.5;
export function assertThreshold(fraction) {
    if (!(fraction >= 0 && fraction <= 1)) {
        throw new Error(`A compaction threshold is a fraction of the context window from 0 to 1, and ${fraction} is not.`);
    }
}
export function thresholdTokens(window, fraction) {
    return window === undefined
        ? UNKNOWN_WINDOW_THRESHOLD
        : Math.max(1, Math.floor(window * fraction));
}
export function budgetAt(window, fraction) {
    const threshold = thresholdTokens(window, fraction);
    return {
        target: Math.min(threshold, Math.floor((window ?? UNKNOWN_WINDOW_THRESHOLD) * TARGET_SHARE)),
        threshold,
    };
}
export function budgetAgainstWindow(window) {
    return { target: Math.floor(window * TARGET_SHARE), threshold: window };
}
export function belowThreshold(ctx, threshold, overheadTokens = 0) {
    return !ctx.requested && !ctx.overflow && ctx.tokens + overheadTokens <= threshold;
}
export function assertFixedPartFits(input) {
    if (input.fixedTokens >= input.threshold) {
        throw new CompactionOverLimitError(`The agent's system prompt, tools, memory and context take ~${Math.round(input.fixedTokens)} tokens, over this model's ~${input.threshold}-token compaction limit. Shorten the instructions, remove tools or trim memory, or raise the compaction threshold.`);
    }
}
export function historyBudget(budget, input) {
    assertFixedPartFits({
        fixedTokens: input.fixedTokens * input.estimateRatio,
        threshold: budget.threshold,
    });
    return {
        target: Math.max(1, Math.floor((budget.target - input.fixedTokens * input.summaryRatio) / input.summaryRatio)),
        threshold: Math.max(1, Math.floor((budget.threshold - input.fixedTokens * input.estimateRatio) / input.estimateRatio)),
    };
}
