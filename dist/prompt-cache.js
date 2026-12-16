import { anthropicNativeCompaction, holdsAnthropicCompaction } from "./vendor/eve/execution/compaction/anthropic.js";
import { openaiNativeCompaction } from "./vendor/eve/execution/compaction/openai.js";
import { prepareNativeCompactionRequest, resolveModelProfile, unreadableCompactionWarning, } from "./vendor/eve/execution/model-port/model-profile.js";
import { applyConversationCacheControl, applyLastToolCacheBreakpoint, applySystemCacheBreakpoint, mergeGatewayAutoCaching, omitGatewayAutoCaching, } from "./vendor/eve/execution/model-port/prompt-cache.js";
export const ANTHROPIC_PROMPT_CACHE_TTLS = ["5m", "1h"];
export function nativeCompactionProfileOf(kind) {
    if (kind === "anthropic")
        return anthropicNativeCompaction;
    if (kind === "openai")
        return openaiNativeCompaction;
    return undefined;
}
export function hasNativeCompactionRecord(messages) {
    for (const message of messages) {
        if (holdsAnthropicCompaction(message))
            return true;
        if (message.role === "assistant" &&
            Array.isArray(message.content) &&
            message.content.some((part) => part.type === "custom" && part.kind === "openai.compaction")) {
            return true;
        }
    }
    return false;
}
export function prepareModelCompactionRequest(profile, modelId, request) {
    const resolved = {
        gateway: profile?.gateway ?? false,
        provider: profile?.provider ?? "unknown",
        anthropicCache: profile?.anthropicCache,
        filesOutsideToolResults: false,
        googleSearchDropsTools: false,
        nativeCompaction: nativeCompactionProfileOf(profile?.nativeCompaction),
        rejectsAssistantFinalPrompt: false,
    };
    const warning = unreadableCompactionWarning(resolved, request.messages, {
        provider: resolved.provider,
        modelId,
    });
    const prepared = prepareNativeCompactionRequest(resolved, {
        messages: request.messages,
        providerOptions: request.providerOptions,
    });
    return {
        messages: prepared.messages,
        providerOptions: prepared.providerOptions,
        warning,
    };
}
export function modelCacheProfile(model, promptCache) {
    const { anthropicCache, gateway, nativeCompaction, provider } = resolveModelProfile(model, promptCache);
    const nativeKind = nativeCompaction === anthropicNativeCompaction
        ? "anthropic"
        : nativeCompaction === openaiNativeCompaction
            ? "openai"
            : undefined;
    if (gateway && promptCache !== undefined && provider !== "anthropic") {
        const id = typeof model === "string" ? model : model.modelId;
        throw new Error(`modelOptions.promptCache applies to Anthropic models and to models that teve calls directly, but "${id}" routes through AI Gateway, which manages its own prompt caching. Remove promptCache.`);
    }
    if (anthropicCache === undefined && !gateway && nativeKind === undefined)
        return undefined;
    return {
        gateway,
        provider,
        ...(anthropicCache !== undefined && { anthropicCache }),
        ...(nativeKind !== undefined && { nativeCompaction: nativeKind }),
    };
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
            if (cache === undefined && !gatewayAnchorsFirstMessage) {
                return [base, ...own, note].filter((part) => part !== "").join("\n\n");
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
            return messages.length === 0 ? "" : messages;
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
