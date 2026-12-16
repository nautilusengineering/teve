import type { LanguageModel, ModelMessage } from "ai";
import type { AgentPromptCacheDefinition, AnthropicPromptCacheTtl } from "../../../../schedules/shims/eve.js";
import type { NativeCompaction } from "../../shared/compaction-strategy.js";
import type { JsonObject } from "../../shared/json.js";
type ProviderOptions = Record<string, JsonObject> | undefined;
export interface NativeCompactionProfile extends NativeCompaction {
    readonly isTrigger: (providerOptions: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined) => boolean;
    readonly prepare: (request: {
        readonly gateway: boolean;
        readonly messages: readonly ModelMessage[];
        readonly providerOptions: ProviderOptions;
    }) => {
        readonly messages: ModelMessage[];
        readonly providerOptions: ProviderOptions;
    };
}
export interface ModelProfile {
    readonly gateway: boolean;
    readonly provider: string;
    readonly anthropicCache: {
        readonly ttl: AnthropicPromptCacheTtl;
    } | undefined;
    readonly filesOutsideToolResults: boolean;
    readonly googleSearchDropsTools: boolean;
    readonly nativeCompaction: NativeCompactionProfile | undefined;
    readonly rejectsAssistantFinalPrompt: boolean;
}
export declare function modelIdentity(model: LanguageModel): {
    readonly provider: string;
    readonly modelId: string;
};
export declare function resolveModelProfile(model: LanguageModel, promptCache?: AgentPromptCacheDefinition): ModelProfile;
export declare function prepareNativeCompactionRequest(profile: ModelProfile, request: {
    readonly messages: readonly ModelMessage[];
    readonly providerOptions: ProviderOptions;
}): {
    readonly messages: ModelMessage[];
    readonly providerOptions: ProviderOptions;
};
export declare function unreadableCompactionWarning(profile: ModelProfile, messages: readonly ModelMessage[], model: {
    readonly provider: string;
    readonly modelId: string;
}): string | undefined;
export declare function nativeCompactionFor(model: {
    readonly provider: string;
    readonly modelId: string;
}): NativeCompactionProfile | undefined;
export {};
