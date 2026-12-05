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
            provider: vendor,
        };
    }
    const anthropic = promptCache?.anthropic !== undefined ||
        provider.includes("anthropic") ||
        (provider.includes("bedrock") && modelId.includes("anthropic"));
    return {
        anthropicCache: anthropic ? { ttl: promptCache?.anthropic?.ttl ?? "5m" } : undefined,
        filesOutsideToolResults: provider.endsWith(".chat"),
        gateway: false,
        googleSearchDropsTools: PRE_GEMINI_3_MODEL.test(modelId),
        provider: topLevelProvider,
    };
}
const PRE_GEMINI_3_MODEL = /(^|\/)gemini-(?:[12](?:[.-]|$)|pro(?:-vision)?$|robotics-er-1\.5(?:[.-]|$))/i;
function lowerCaseOrEmpty(value) {
    return typeof value === "string" ? value.toLowerCase() : "";
}
