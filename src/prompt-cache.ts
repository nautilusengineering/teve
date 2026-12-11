// Model option types are adapted from shared/agent-definition.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import type { Duration } from "@temporalio/common";
import type { JSONValue, LanguageModel, ModelMessage, SystemModelMessage, ToolSet } from "ai";
import { type ModelProfile, resolveModelProfile } from "./vendor/eve/harness/model-profile.js";
import {
  applyConversationCacheControl,
  applyLastToolCacheBreakpoint,
  applySystemCacheBreakpoint,
  mergeGatewayAutoCaching,
  omitGatewayAutoCaching,
} from "./vendor/eve/harness/prompt-cache.js";

/**
 * Options for the agent's model, as in eve. The type is from
 * shared/agent-definition.ts in vercel/eve@08034cde67d2.
 */
export interface AgentModelOptionsDefinition {
  readonly providerOptions?: ModelProviderOptions;
  readonly promptCache?: AgentPromptCacheDefinition;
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

export const ANTHROPIC_PROMPT_CACHE_TTLS: readonly AnthropicPromptCacheTtl[] = ["5m", "1h"];

export type ModelCacheProfile = Pick<ModelProfile, "gateway" | "provider"> & {
  anthropicCache?: NonNullable<ModelProfile["anthropicCache"]>;
};

export function modelCacheProfile(
  model: LanguageModel,
  promptCache: AgentPromptCacheDefinition | undefined
): ModelCacheProfile | undefined {
  const { anthropicCache, gateway, provider } = resolveModelProfile(model, promptCache);
  if (gateway && promptCache !== undefined && provider !== "anthropic") {
    const id = typeof model === "string" ? model : model.modelId;
    throw new Error(
      `modelOptions.promptCache applies to Anthropic models and to models that teve calls directly, but "${id}" routes through AI Gateway, which manages its own prompt caching. Remove promptCache.`
    );
  }
  if (anthropicCache === undefined && !gateway) return undefined;
  return { gateway, provider, ...(anthropicCache !== undefined && { anthropicCache }) };
}

function systemMessage(parts: readonly string[]): SystemModelMessage | undefined {
  const content = parts.filter((part) => part !== "").join("\n\n");
  return content === "" ? undefined : { role: "system", content };
}

export function promptCaching(profile: ModelCacheProfile | undefined) {
  const cache = profile?.anthropicCache;
  // Anthropic accepts at most four breakpoints per request. Strip the previous call's breakpoints before
  // placing new ones.
  const unmarked = new Map<ModelMessage, ModelMessage>();
  return {
    tools: (tools: ToolSet): ToolSet => (cache === undefined ? tools : applyLastToolCacheBreakpoint(tools, cache)),
    system: (
      instructions: string | readonly string[],
      extraSystemNote?: string
    ): string | SystemModelMessage | SystemModelMessage[] | undefined => {
      const [base = "", ...own] = typeof instructions === "string" ? [instructions] : instructions;
      const note = extraSystemNote ?? "";
      const gatewayAnchorsFirstMessage = profile?.gateway === true && profile.provider === "anthropic";
      if (cache === undefined && typeof instructions === "string" && note === "") {
        return instructions;
      }
      if (cache === undefined && !gatewayAnchorsFirstMessage) {
        return systemMessage([base, ...own, note]);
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
      if (messages.length === 0) return typeof instructions === "string" ? "" : undefined;
      return messages;
    },
    providerOptions: (own?: ModelProviderOptions): ModelProviderOptions | undefined => {
      if (profile?.gateway && cache === undefined) {
        return mergeGatewayAutoCaching(own, profile.provider) as ModelProviderOptions;
      }
      if (own === undefined) return undefined;
      return profile?.gateway ? (omitGatewayAutoCaching(own) as ModelProviderOptions) : own;
    },
    received: (messages: ModelMessage[]): ModelMessage[] =>
      unmarked.size === 0 ? messages : messages.map((message) => unmarked.get(message) ?? message),
    sent: (messages: ModelMessage[]): ModelMessage[] | undefined => {
      if (cache === undefined) return undefined;
      const marked = applyConversationCacheControl(messages, cache);
      marked.forEach((message, index) => {
        const original = messages[index] as ModelMessage;
        if (message !== original) unmarked.set(message, original);
      });
      return marked;
    },
  };
}
