export const CACHE_TTL_MS = { "5m": 5 * 60_000, "1h": 60 * 60_000 };
export const KEEP_WARM_INTERVAL_MS = {
    "5m": 4 * 60_000,
    "1h": 50 * 60_000,
};
export const KEEP_WARM_MAX_IDLE_MS = {
    "5m": 60 * 60_000,
    "1h": 24 * 60 * 60_000,
};
export const TEVE_PROVIDER_OPTIONS = "teve";
export const keepWarmOptions = (own) => ({
    ...own,
    [TEVE_PROVIDER_OPTIONS]: { keepWarm: true },
});
export const isKeepWarm = (params) => params.providerOptions?.[TEVE_PROVIDER_OPTIONS]?.keepWarm === true;
export function withoutTeveOptions(params) {
    if (params.providerOptions?.[TEVE_PROVIDER_OPTIONS] === undefined)
        return params;
    const { [TEVE_PROVIDER_OPTIONS]: _own, ...providerOptions } = params.providerOptions;
    return { ...params, providerOptions };
}
/**
 * The AI SDK requires an output limit of at least one. Middleware lowers it to zero in Anthropic
 * keep-warm requests.
 */
export const KEEP_WARM_MAX_OUTPUT_TOKENS = 1;
export function keepWarmBody(body) {
    const config = body.output_config;
    return { ...body, max_tokens: config?.format === undefined ? 0 : 1 };
}
/**
 * End a keep-warm request at the last user or tool message. Anthropic rejects a trailing assistant
 * message.
 */
export function withoutLastAnswer(messages) {
    const end = messages.findLastIndex((message) => message.role !== "assistant") + 1;
    return messages.slice(0, end);
}
