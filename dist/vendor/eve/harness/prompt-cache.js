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
    if (gateway === null || typeof gateway !== "object" || Array.isArray(gateway)) {
        return { ...providerOptions };
    }
    const { caching, ...rest } = gateway;
    return { ...providerOptions, gateway: caching === "auto" ? rest : gateway };
}
export function applyLastToolCacheBreakpoint(tools, cache) {
    const entries = Object.entries(tools);
    if (entries.length === 0) {
        return tools;
    }
    const result = {};
    for (let i = 0; i < entries.length; i++) {
        const [name, tool] = entries[i];
        if (i === entries.length - 1) {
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
    mark(out.length - 1);
    for (let i = out.length - 2; i >= 0; i--) {
        if (out[i]?.role === "assistant") {
            mark(i);
            break;
        }
    }
    return out;
}
