export const DEFAULT_COMPACTION_THRESHOLD = 0.9;
export function compactionStrategy(value, field) {
    if (typeof value !== "function") {
        throw new Error(`"${field}" must be a compaction strategy: a function.`);
    }
    return value;
}
const INTERNALS = new WeakMap();
export function withCompactionInternals(ctx, internals) {
    const estimateRatio = internals.estimateRatio ?? 1;
    INTERNALS.set(ctx, {
        ...(internals.defaultThreshold !== undefined && {
            defaultThreshold: internals.defaultThreshold,
        }),
        estimateRatio,
        ...(internals.getSandbox !== undefined && { getSandbox: internals.getSandbox }),
        nativeCompaction: internals.nativeCompaction,
        recompacting: internals.recompacting,
        summaryRatio: internals.summaryRatio ?? estimateRatio,
    });
    return ctx;
}
export function deriveCompactionContext(ctx, changes) {
    const derived = { ...ctx, ...changes };
    const internals = INTERNALS.get(ctx);
    if (internals !== undefined)
        INTERNALS.set(derived, internals);
    return derived;
}
export function defaultCompactionThresholdOf(ctx) {
    return INTERNALS.get(ctx)?.defaultThreshold;
}
export function getSandboxOf(ctx) {
    return INTERNALS.get(ctx)?.getSandbox;
}
export function copyCompactionInternals(from, to) {
    const internals = INTERNALS.get(from);
    if (internals !== undefined)
        INTERNALS.set(to, internals);
    return to;
}
export function nativeCompactionOf(ctx) {
    return INTERNALS.get(ctx)?.nativeCompaction;
}
export function isRecompacting(ctx) {
    return INTERNALS.get(ctx)?.recompacting === true;
}
export function estimateRatioOf(ctx) {
    return INTERNALS.get(ctx)?.estimateRatio ?? 1;
}
/**
 * A summary or provider request was longer than the model's context window. A strategy can catch
 * it from `ctx.call()`, drop part of what it sent, and call again.
 */
export class CompactionOverflowError extends Error {
    name = "CompactionOverflowError";
    constructor(options) {
        super("The compaction request is longer than the model's context window.", options);
    }
}
export function summaryRatioOf(ctx) {
    return INTERNALS.get(ctx)?.summaryRatio ?? 1;
}
