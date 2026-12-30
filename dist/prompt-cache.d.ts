import type { Duration } from "@temporalio/common";
import type { JSONValue, LanguageModel, ModelMessage, SystemModelMessage, ToolSet } from "ai";
import { type ModelProfile, type NativeCompactionProfile } from "./vendor/eve/execution/model-port/model-profile.js";
/**
 * Options for the agent's model, as in eve. The type is from
 * shared/agent-definition.ts in vercel/eve@08034cde67d2.
 */
export interface AgentModelOptionsDefinition {
    readonly providerOptions?: ModelProviderOptions;
    readonly promptCache?: AgentPromptCacheDefinition;
    readonly experimentalCacheAwareWaits?: boolean;
    /** Reuses a direct Anthropic session's existing cache while it is idle. Disabled by default. */
    readonly promptCacheKeepWarm?: boolean | PromptCacheKeepWarmDefinition;
}
export interface PromptCacheKeepWarmDefinition {
    /**
     * How long after the session's last request to Anthropic the next
     * keep-warm request goes out. Default: `"50 minutes"` with the 1-hour
     * cache, and `"4 minutes"` with the 5-minute cache. It has to be shorter
     * than the cache lives.
     */
    readonly interval?: Duration;
    /**
     * How long a session that gets no message keeps its cache warm. After
     * that, the session's next model call writes the cache again. Default:
     * `"24 hours"` with the 1-hour cache, and `"1 hour"` with the 5-minute
     * cache.
     */
    readonly maxIdle?: Duration;
}
export interface AgentPromptCacheDefinition {
    readonly anthropic?: AgentAnthropicPromptCacheDefinition;
}
export interface AgentAnthropicPromptCacheDefinition {
    /** Anthropic cache lifetime. The default is "5m". A one-hour write costs more than a five-minute write. */
    readonly ttl?: AnthropicPromptCacheTtl;
}
export type AnthropicPromptCacheTtl = "5m" | "1h";
export type ModelProviderOptions = Record<string, Record<string, JSONValue>>;
export declare const ANTHROPIC_PROMPT_CACHE_TTLS: readonly AnthropicPromptCacheTtl[];
export type NativeCompactionKind = "anthropic" | "openai";
export type ModelCacheProfile = Pick<ModelProfile, "gateway" | "provider"> & {
    anthropicCache?: NonNullable<ModelProfile["anthropicCache"]>;
    nativeCompaction?: NativeCompactionKind;
};
export declare function nativeCompactionProfileOf(kind: NativeCompactionKind | undefined): NativeCompactionProfile | undefined;
export declare function hasNativeCompactionRecord(messages: readonly ModelMessage[]): boolean;
export declare function lastNativeCompactionIndex(messages: readonly ModelMessage[]): number;
export declare function nativeCompactionRecordIndex(profile: ModelCacheProfile | undefined, messages: readonly ModelMessage[]): number;
export declare function canRunNativeCompaction(profile: ModelCacheProfile | undefined, messages: readonly ModelMessage[]): boolean;
export declare function hasNativeCompactionTrigger(profile: ModelCacheProfile | undefined, providerOptions: ModelProviderOptions | undefined): boolean;
export declare function compactionHeadLength(messages: readonly ModelMessage[]): number;
export declare function prepareModelCompactionRequest(profile: ModelCacheProfile | undefined, modelId: string, request: {
    readonly messages: readonly ModelMessage[];
    readonly providerOptions: ModelProviderOptions | undefined;
}): {
    readonly messages: ModelMessage[];
    readonly providerOptions: ModelProviderOptions | undefined;
    readonly warning: string | undefined;
};
export declare function modelCacheProfile(model: LanguageModel, promptCache: AgentPromptCacheDefinition | undefined): ModelCacheProfile | undefined;
export declare const PROMPT_CACHE_ANNOUNCEMENT_KEY = "teve.promptCache";
export declare function cacheAwareWaitHint(agent: {
    experimentalCacheAwareWaits?: boolean;
    modelProfile?: ModelCacheProfile;
    providerOptions?: ModelProviderOptions;
}, previous?: string): string | undefined;
export declare function promptCaching(profile: ModelCacheProfile | undefined): {
    tools: (tools: ToolSet) => ToolSet;
    system: (instructions: string | readonly string[], extraSystemNote?: string) => string | SystemModelMessage[];
    providerOptions: (own?: ModelProviderOptions) => ModelProviderOptions | undefined;
    received: (messages: ModelMessage[]) => ModelMessage[];
    sent: (messages: ModelMessage[]) => ModelMessage[] | undefined;
};
