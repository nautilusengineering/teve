import { isObject } from "../../shared/guards.js";
const ANTHROPIC_CACHE_MARKERS = Object.freeze({
    "5m": Object.freeze({
        anthropic: Object.freeze({ cacheControl: Object.freeze({ type: "ephemeral" }) }),
        bedrock: Object.freeze({ cachePoint: Object.freeze({ type: "default" }) }),
    }),
    "1h": Object.freeze({
        anthropic: Object.freeze({ cacheControl: Object.freeze({ type: "ephemeral", ttl: "1h" }) }),
        bedrock: Object.freeze({ cachePoint: Object.freeze({ type: "default", ttl: "1h" }) }),
    }),
});
export function mergeGatewayAutoCaching(base, provider) {
    const baseGateway = base?.gateway !== undefined && typeof base.gateway === "object" && base.gateway !== null
        ? base.gateway
        : undefined;
    const caching = baseGateway?.caching ?? "auto";
    const mergedGateway = { ...baseGateway, caching };
    if (caching === "auto" && provider === "anthropic") {
        mergedGateway.cacheAnchorMessageIndex = baseGateway?.cacheAnchorMessageIndex ?? 0;
    }
    return {
        ...base,
        gateway: mergedGateway,
    };
}
export function omitGatewayAutoCaching(providerOptions) {
    const gateway = providerOptions.gateway;
    if (!isObject(gateway)) {
        return { ...providerOptions };
    }
    const { caching, ...rest } = gateway;
    return { ...providerOptions, gateway: caching === "auto" ? rest : gateway };
}
const OPENAI_CACHE_OPTION_KEYS = new Set([
    "promptCacheKey",
    "promptCacheOptions",
    "promptCacheRetention",
]);
const VERTEX_CACHE_OPTION_KEYS = new Set([
    "cacheControl",
    "cache_control",
    "cachedContent",
]);
const PROMPT_CACHE_OPTION_KEYS = new Map([
    ["anthropic", new Set(["cacheControl", "cache_control"])],
    ["azure", OPENAI_CACHE_OPTION_KEYS],
    ["bedrock", new Set(["cachePoint"])],
    ["gateway", new Set(["cacheAnchorMessageIndex", "cacheTtl", "cache_ttl"])],
    ["google", new Set(["cachedContent"])],
    ["googleVertex", VERTEX_CACHE_OPTION_KEYS],
    ["openai", OPENAI_CACHE_OPTION_KEYS],
    ["vertex", VERTEX_CACHE_OPTION_KEYS],
]);
export function omitPromptCaching(providerOptions) {
    if (providerOptions === undefined)
        return undefined;
    let changed = false;
    const result = {};
    for (const [namespace, value] of Object.entries(providerOptions)) {
        const keys = PROMPT_CACHE_OPTION_KEYS.get(namespace);
        if (keys === undefined || !isObject(value)) {
            result[namespace] = value;
            continue;
        }
        const entries = Object.entries(value);
        const kept = entries.filter(([key, entry]) => !keys.has(key) && !(namespace === "gateway" && key === "caching" && entry === "auto"));
        if (kept.length === entries.length) {
            result[namespace] = value;
            continue;
        }
        changed = true;
        if (kept.length > 0)
            result[namespace] = Object.fromEntries(kept);
    }
    if (!changed)
        return providerOptions;
    return Object.keys(result).length === 0 ? undefined : result;
}
export function applyLastToolCacheBreakpoint(tools, cache) {
    const entries = Object.entries(tools);
    if (entries.length === 0) {
        return tools;
    }
    let targetIndex = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
        const tool = entries[i]?.[1];
        if (tool?.type !== "provider") {
            targetIndex = i;
            break;
        }
    }
    if (targetIndex === -1) {
        return tools;
    }
    const result = {};
    for (let i = 0; i < entries.length; i++) {
        const [name, tool] = entries[i];
        if (i === targetIndex) {
            const existingProviderOptions = tool.providerOptions !== undefined && typeof tool.providerOptions === "object"
                ? tool.providerOptions
                : undefined;
            result[name] = {
                ...tool,
                providerOptions: {
                    ...existingProviderOptions,
                    ...ANTHROPIC_CACHE_MARKERS[cache.ttl],
                },
            };
        }
        else {
            result[name] = tool;
        }
    }
    return result;
}
export function applySystemCacheBreakpoint(instructions, cache) {
    if (instructions.length === 0)
        return [...instructions];
    const result = [...instructions];
    const last = result[result.length - 1];
    result[result.length - 1] = {
        ...last,
        providerOptions: {
            ...last.providerOptions,
            ...ANTHROPIC_CACHE_MARKERS[cache.ttl],
        },
    };
    return result;
}
export function applyConversationCacheControl(messages, cache) {
    if (messages.length === 0) {
        return [...messages];
    }
    const out = [...messages];
    const mark = (index) => {
        const message = out[index];
        if (message === undefined) {
            return;
        }
        out[index] = {
            ...message,
            providerOptions: {
                ...message.providerOptions,
                ...ANTHROPIC_CACHE_MARKERS[cache.ttl],
            },
        };
    };
    let lastCacheable = -1;
    for (let i = out.length - 1; i >= 0; i--) {
        const candidate = out[i];
        if (candidate !== undefined && !isNonCacheableAssistantMessage(candidate)) {
            lastCacheable = i;
            break;
        }
    }
    if (lastCacheable === -1) {
        return out;
    }
    mark(lastCacheable);
    for (let i = lastCacheable - 1; i >= 0; i--) {
        const candidate = out[i];
        if (candidate?.role === "assistant" && !isNonCacheableAssistantMessage(candidate)) {
            mark(i);
            break;
        }
    }
    return out;
}
function isNonCacheableAssistantMessage(message) {
    if (message.role !== "assistant")
        return false;
    if (!Array.isArray(message.content) || message.content.length === 0)
        return false;
    return message.content.every((part) => part.type === "reasoning" || (part.type === "text" && part.text.length === 0));
}
