import { CHECKPOINT_MARKER } from "./compaction.js";
import { KEEP_WARM_INTERVAL_MS } from "./keep-warm.js";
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
function holdsOpenAICompaction(message) {
    return (message.role === "assistant" &&
        Array.isArray(message.content) &&
        message.content.some((part) => part.type === "custom" && part.kind === "openai.compaction"));
}
export function hasNativeCompactionRecord(messages) {
    return lastNativeCompactionIndex(messages) !== -1;
}
export function lastNativeCompactionIndex(messages) {
    return messages.findLastIndex((message) => holdsAnthropicCompaction(message) || holdsOpenAICompaction(message));
}
export function nativeCompactionRecordIndex(profile, messages) {
    if (profile?.nativeCompaction === "anthropic")
        return messages.findLastIndex(holdsAnthropicCompaction);
    if (profile?.nativeCompaction === "openai")
        return messages.findLastIndex(holdsOpenAICompaction);
    return -1;
}
export function canRunNativeCompaction(profile, messages) {
    const at = nativeCompactionRecordIndex(profile, messages);
    return at === -1 || messages.slice(at + 1).some((message) => message.role !== "user");
}
export function hasNativeCompactionTrigger(profile, providerOptions) {
    return nativeCompactionProfileOf(profile?.nativeCompaction)?.isTrigger(providerOptions) === true;
}
export function compactionHeadLength(messages) {
    const at = lastNativeCompactionIndex(messages);
    if (at >= 0) {
        if (messages[at + 1]?.role === "user" &&
            messages[at + 1]?.content === CHECKPOINT_MARKER &&
            messages[at + 2]?.role === "assistant") {
            return at + 3;
        }
        return at + 1;
    }
    return Math.min(2, messages.length);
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
    const rawWarning = unreadableCompactionWarning(resolved, request.messages, {
        provider: resolved.provider,
        modelId,
    });
    const warning = rawWarning?.replace(/\beve\b/g, "teve");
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
export const PROMPT_CACHE_ANNOUNCEMENT_KEY = "teve.promptCache";
function waitHint(ttl) {
    const seconds = KEEP_WARM_INTERVAL_MS[ttl] / 1000;
    return `Prompt cache: prefix stays warm ~${ttl} from request start (waits/tools do not refresh it). For large contexts, keep waits, sleeps, or polls <=${seconds}s to hit cache; never shorten requested delays.`;
}
export function cacheAwareWaitHint(agent, previous) {
    const profile = agent.modelProfile;
    if (agent.experimentalCacheAwareWaits && profile) {
        if (profile.anthropicCache)
            return waitHint(profile.anthropicCache.ttl);
        if (profile.gateway && profile.provider === "anthropic" &&
            promptCaching(profile).providerOptions(agent.providerOptions)?.gateway?.caching === "auto") {
            return waitHint("5m");
        }
    }
    if (previous === undefined)
        return undefined;
    const prior = ANTHROPIC_PROMPT_CACHE_TTLS.find((ttl) => previous === waitHint(ttl));
    return prior === undefined ? undefined :
        `Prompt cache: active model no longer uses the ${prior} wait budget; do not shorten waits or split sleeps.`;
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
