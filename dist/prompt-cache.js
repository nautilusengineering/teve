import { resolveModelProfile } from "./vendor/eve/harness/model-profile.js";
import { applyConversationCacheControl, applyLastToolCacheBreakpoint, applySystemCacheBreakpoint, mergeGatewayAutoCaching, omitGatewayAutoCaching, } from "./vendor/eve/harness/prompt-cache.js";
export const ANTHROPIC_PROMPT_CACHE_TTLS = ["5m", "1h"];
export function modelCacheProfile(model, promptCache) {
    const { anthropicCache, gateway, provider } = resolveModelProfile(model, promptCache);
    if (gateway && promptCache !== undefined && provider !== "anthropic") {
        const id = typeof model === "string" ? model : model.modelId;
        throw new Error(`modelOptions.promptCache applies to Anthropic models and to models that teve calls directly, but "${id}" routes through AI Gateway, which manages its own prompt caching. Remove promptCache.`);
    }
    if (anthropicCache === undefined && !gateway)
        return undefined;
    return { gateway, provider, ...(anthropicCache !== undefined && { anthropicCache }) };
}
export function promptCaching(profile) {
    const cache = profile?.anthropicCache;
    // Anthropic accepts at most four breakpoints per request. Strip the previous call's breakpoints before
    // placing new ones.
    const unmarked = new Map();
    return {
        tools: (tools) => (cache === undefined ? tools : applyLastToolCacheBreakpoint(tools, cache)),
        system: (instructions) => cache === undefined || instructions === ""
            ? instructions
            : applySystemCacheBreakpoint([{ role: "system", content: instructions }], cache),
        providerOptions: (own) => {
            if (profile?.gateway && cache === undefined) {
                return mergeGatewayAutoCaching(own, profile.provider);
            }
            if (own === undefined)
                return undefined;
            return profile?.gateway ? omitGatewayAutoCaching(own) : own;
        },
        received: (messages) => unmarked.size === 0 ? messages : messages.map((message) => unmarked.get(message) ?? message),
        sent: (messages) => {
            if (cache === undefined)
                return undefined;
            const marked = applyConversationCacheControl(messages, cache);
            marked.forEach((message, index) => {
                const original = messages[index];
                if (message !== original)
                    unmarked.set(message, original);
            });
            return marked;
        },
    };
}
