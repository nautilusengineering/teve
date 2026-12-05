import type { ModelMessage, SystemModelMessage, ToolSet } from "ai";
import type { ModelProfile } from "./model-profile.js";
type AnthropicCache = NonNullable<ModelProfile["anthropicCache"]>;
export declare function mergeGatewayAutoCaching(base: Readonly<Record<string, unknown>> | undefined, provider: string): Record<string, unknown>;
export declare function omitGatewayAutoCaching(providerOptions: Readonly<Record<string, unknown>>): Record<string, unknown>;
export declare function applyLastToolCacheBreakpoint(tools: ToolSet, cache: AnthropicCache): ToolSet;
export declare function applySystemCacheBreakpoint(instructions: readonly SystemModelMessage[], cache: AnthropicCache): SystemModelMessage[];
export declare function applyConversationCacheControl(messages: readonly ModelMessage[], cache: AnthropicCache): ModelMessage[];
export {};
