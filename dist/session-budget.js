export const ZERO_USAGE = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
export const DEFAULT_SESSION_USAGE_LIMIT = ({ window }) => window.inputTokens - window.cacheReadTokens >= 40_000_000;
export const SESSION_USAGE_LIMIT_REACHED = {
    code: "SESSION_USAGE_LIMIT_REACHED",
    message: "The session reached its usage limit.",
};
export function addTokenUsage(a, b) {
    return {
        inputTokens: a.inputTokens + b.inputTokens,
        outputTokens: a.outputTokens + b.outputTokens,
        cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
        cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
        ...(a.costUsd !== undefined || b.costUsd !== undefined ? { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) } : {}),
        ...(a.marketCostUsd !== undefined || b.marketCostUsd !== undefined
            ? { marketCostUsd: (a.marketCostUsd ?? 0) + (b.marketCostUsd ?? 0) } : {}),
    };
}
export function usageSince(total, start = ZERO_USAGE) {
    return {
        inputTokens: total.inputTokens - start.inputTokens,
        outputTokens: total.outputTokens - start.outputTokens,
        cacheReadTokens: total.cacheReadTokens - start.cacheReadTokens,
        cacheWriteTokens: total.cacheWriteTokens - start.cacheWriteTokens,
        ...(total.costUsd !== undefined && { costUsd: total.costUsd - (start.costUsd ?? 0) }),
        ...(total.marketCostUsd !== undefined && { marketCostUsd: total.marketCostUsd - (start.marketCostUsd ?? 0) }),
    };
}
export function readSessionUsageLimit(limits, file) {
    if (limits === undefined)
        return undefined;
    const invalid = () => new Error(`${file}: invalid limits.sessionUsage. Use false, a predicate, or { limit, onExceed: "ask" | "fail" }.`);
    if (limits === null || typeof limits !== "object" || Array.isArray(limits) ||
        Object.keys(limits).some((key) => key !== "sessionUsage"))
        throw invalid();
    const value = limits.sessionUsage;
    if (value === undefined || value === false)
        return value;
    if (typeof value === "function")
        return { limit: value };
    if (value === null || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some((key) => key !== "limit" && key !== "onExceed"))
        throw invalid();
    const { limit, onExceed } = value;
    if (typeof limit !== "function" || (onExceed !== undefined && onExceed !== "ask" && onExceed !== "fail"))
        throw invalid();
    return { limit, onExceed };
}
function parseCost(value) {
    if (typeof value === "string" && /^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()))
        value = Number(value);
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
export function providerCosts(metadata) {
    const gateway = metadata?.gateway;
    const openrouter = metadata?.openrouter;
    const costUsd = parseCost(gateway?.cost) ?? parseCost(openrouter?.usage?.cost);
    const marketCostUsd = parseCost(gateway?.marketCost);
    return {
        ...(costUsd !== undefined && { costUsd }),
        ...(marketCostUsd !== undefined && { marketCostUsd }),
    };
}
export function readTokenUsage(usage, costs) {
    if (usage?.inputTokens == null || usage?.outputTokens == null)
        return;
    return {
        inputTokens: usage.inputTokens.total ?? 0,
        outputTokens: usage.outputTokens.total ?? 0,
        cacheReadTokens: usage.inputTokens.cacheRead ?? 0,
        cacheWriteTokens: usage.inputTokens.cacheWrite ?? 0,
        ...costs,
    };
}
