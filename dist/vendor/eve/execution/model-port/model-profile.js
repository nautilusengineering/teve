import { anthropicNativeCompaction, anthropicUnreadableWarning, supportsAnthropicCompaction, withoutAnthropicCompaction, } from "../compaction/anthropic.js";
import { openaiNativeCompaction, openaiUnreadableWarning, supportsOpenAICompaction, withoutOpenAICompaction, } from "../compaction/openai.js";
export function modelIdentity(model) {
    return typeof model === "string"
        ? { provider: "gateway", modelId: model }
        : { provider: model.provider, modelId: model.modelId };
}
export function resolveModelProfile(model, promptCache) {
    const provider = typeof model === "string" ? "gateway" : lowerCaseOrEmpty(model.provider);
    const modelId = typeof model === "string" ? model : lowerCaseOrEmpty(model.modelId);
    const topLevelProvider = provider.split(".")[0];
    if (topLevelProvider === "gateway") {
        const vendor = modelId.split("/")[0];
        const oneHour = vendor === "anthropic" && promptCache?.anthropic?.ttl === "1h";
        return {
            anthropicCache: oneHour ? { ttl: "1h" } : undefined,
            filesOutsideToolResults: false,
            gateway: true,
            googleSearchDropsTools: PRE_GEMINI_3_MODEL.test(modelId),
            nativeCompaction: nativeCompactionFor({ modelId, provider }),
            provider: vendor,
            rejectsAssistantFinalPrompt: vendor === "anthropic",
        };
    }
    const anthropic = promptCache?.anthropic !== undefined ||
        provider.includes("anthropic") ||
        (provider.includes("bedrock") && modelId.includes("anthropic"));
    return {
        anthropicCache: anthropic ? { ttl: promptCache?.anthropic?.ttl ?? "5m" } : undefined,
        filesOutsideToolResults: provider.endsWith(".chat") || provider.includes("openai-compatible"),
        gateway: false,
        googleSearchDropsTools: PRE_GEMINI_3_MODEL.test(modelId),
        nativeCompaction: nativeCompactionFor({ modelId, provider }),
        provider: topLevelProvider,
        rejectsAssistantFinalPrompt: anthropic,
    };
}
function foreignCompaction(profile) {
    if (profile.nativeCompaction === anthropicNativeCompaction) {
        return { strip: withoutOpenAICompaction, warn: openaiUnreadableWarning };
    }
    if (profile.nativeCompaction === openaiNativeCompaction) {
        return { strip: withoutAnthropicCompaction, warn: anthropicUnreadableWarning };
    }
    return {
        strip: (messages) => withoutAnthropicCompaction(withoutOpenAICompaction(messages)),
        warn: (messages, model) => openaiUnreadableWarning(messages, model) ?? anthropicUnreadableWarning(messages, model),
    };
}
export function prepareNativeCompactionRequest(profile, request) {
    const messages = foreignCompaction(profile).strip(request.messages);
    if (profile.nativeCompaction === undefined)
        return { messages, providerOptions: request.providerOptions };
    return profile.nativeCompaction.prepare({
        gateway: profile.gateway,
        messages,
        providerOptions: request.providerOptions,
    });
}
export function unreadableCompactionWarning(profile, messages, model) {
    return foreignCompaction(profile).warn(messages, model);
}
export function nativeCompactionFor(model) {
    if (supportsOpenAICompaction(model))
        return openaiNativeCompaction;
    return supportsAnthropicCompaction(model) ? anthropicNativeCompaction : undefined;
}
const PRE_GEMINI_3_MODEL = /(^|\/)gemini-(?:[12](?:[.-]|$)|pro(?:-vision)?$|robotics-er-1\.5(?:[.-]|$))/i;
function lowerCaseOrEmpty(value) {
    return typeof value === "string" ? value.toLowerCase() : "";
}
