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
function systemMessage(parts) {
    const content = parts.filter((part) => part !== "").join("\n\n");
    return content === "" ? undefined : { role: "system", content };
}
export function promptCaching(profile) {
    const cache = profile?.anthropicCache;
    // Anthropic accepts at most four breakpoints per request. Strip the previous call's breakpoints before
    // placing new ones.
    const unmarked = new Map();
    return {
        tools: (tools) => (cache === undefined ? tools : applyLastToolCacheBreakpoint(tools, cache)),
        system: (instructions, extraSystemNote) => {
            const [base = "", ...own] = typeof instructions === "string" ? [instructions] : instructions;
            const note = extraSystemNote ?? "";
            const gatewayAnchorsFirstMessage = profile?.gateway === true && profile.provider === "anthropic";
            if (cache === undefined && typeof instructions === "string" && note === "") {
                return instructions;
            }
            if (cache === undefined && !gatewayAnchorsFirstMessage) {
                return systemMessage([base, ...own, note]);
            }
            const baseMessage = systemMessage([base]);
            const ownMessage = systemMessage([...own, note]);
            const messages = [
                ...(baseMessage === undefined
                    ? []
                    : cache !== undefined
                        ? applySystemCacheBreakpoint([baseMessage], cache)
                        : [baseMessage]),
                ...(ownMessage === undefined ? [] : [ownMessage]),
            ];
            if (messages.length === 0)
                return typeof instructions === "string" ? "" : undefined;
            return messages;
        },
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
