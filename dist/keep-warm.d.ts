import type { JSONValue, ModelMessage } from "ai";
import type { AnthropicPromptCacheTtl, ModelProviderOptions } from "./prompt-cache.js";
export declare const CACHE_TTL_MS: Readonly<Record<AnthropicPromptCacheTtl, number>>;
export declare const KEEP_WARM_INTERVAL_MS: Readonly<Record<AnthropicPromptCacheTtl, number>>;
export declare const KEEP_WARM_MAX_IDLE_MS: Readonly<Record<AnthropicPromptCacheTtl, number>>;
export interface KeepWarmSettings {
    intervalMs: number;
    maxIdleMs: number;
    ttlMs: number;
}
export declare const TEVE_PROVIDER_OPTIONS = "teve";
export declare const keepWarmOptions: (own: ModelProviderOptions | undefined) => ModelProviderOptions;
export declare const isKeepWarm: (params: {
    providerOptions?: Record<string, Record<string, JSONValue | undefined>> | undefined;
}) => boolean;
export declare function withoutTeveOptions<T extends {
    providerOptions?: Record<string, unknown> | undefined;
}>(params: T): T;
/**
 * The AI SDK requires an output limit of at least one. Middleware lowers it to zero in Anthropic
 * keep-warm requests.
 */
export declare const KEEP_WARM_MAX_OUTPUT_TOKENS = 1;
export declare function keepWarmBody(body: Record<string, unknown>): Record<string, unknown>;
/**
 * End a keep-warm request at the last user or tool message. Anthropic rejects a trailing assistant
 * message.
 */
export declare function withoutLastAnswer(messages: readonly ModelMessage[]): ModelMessage[];
