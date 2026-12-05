import type { LanguageModel } from "ai";
import type { AgentPromptCacheDefinition, AnthropicPromptCacheTtl } from "../../../schedules/shims/eve.js";
export interface ModelProfile {
    readonly gateway: boolean;
    readonly provider: string;
    readonly anthropicCache: {
        readonly ttl: AnthropicPromptCacheTtl;
    } | undefined;
    readonly filesOutsideToolResults: boolean;
    readonly googleSearchDropsTools: boolean;
}
export declare function resolveModelProfile(model: LanguageModel, promptCache?: AgentPromptCacheDefinition): ModelProfile;
