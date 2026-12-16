// Model option types are adapted from shared/agent-definition.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import type { Duration } from "@temporalio/common";
import type { JSONValue, LanguageModel, ModelMessage, SystemModelMessage, ToolSet } from "ai";
import { anthropicNativeCompaction, holdsAnthropicCompaction } from "./vendor/eve/execution/compaction/anthropic.js";
import { openaiNativeCompaction } from "./vendor/eve/execution/compaction/openai.js";
import {
  type ModelProfile,
  type NativeCompactionProfile,
  prepareNativeCompactionRequest,
  resolveModelProfile,
  unreadableCompactionWarning,
} from "./vendor/eve/execution/model-port/model-profile.js";
import {
  applyConversationCacheControl,
  applyLastToolCacheBreakpoint,
  applySystemCacheBreakpoint,
  mergeGatewayAutoCaching,
  omitGatewayAutoCaching,
} from "./vendor/eve/execution/model-port/prompt-cache.js";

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

export type NativeCompactionKind = "anthropic" | "openai";

export type ModelCacheProfile = Pick<ModelProfile, "gateway" | "provider"> & {
  anthropicCache?: NonNullable<ModelProfile["anthropicCache"]>;
  nativeCompaction?: NativeCompactionKind;
};

export function nativeCompactionProfileOf(kind: NativeCompactionKind | undefined): NativeCompactionProfile | undefined {
  if (kind === "anthropic") return anthropicNativeCompaction;
  if (kind === "openai") return openaiNativeCompaction;
  return undefined;
}

export function hasNativeCompactionRecord(messages: readonly ModelMessage[]): boolean {
  for (const message of messages) {
    if (holdsAnthropicCompaction(message)) return true;
    if (
      message.role === "assistant" &&
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === "custom" && part.kind === "openai.compaction")
    ) {
      return true;
    }
  }
  return false;
}

export function prepareModelCompactionRequest(
  profile: ModelCacheProfile | undefined,
  modelId: string,
  request: {
    readonly messages: readonly ModelMessage[];
    readonly providerOptions: ModelProviderOptions | undefined;
  },
): {
  readonly messages: ModelMessage[];
  readonly providerOptions: ModelProviderOptions | undefined;
  readonly warning: string | undefined;
} {
  const resolved: ModelProfile = {
    gateway: profile?.gateway ?? false,
    provider: profile?.provider ?? "unknown",
    anthropicCache: profile?.anthropicCache,
    filesOutsideToolResults: false,
    googleSearchDropsTools: false,
    nativeCompaction: nativeCompactionProfileOf(profile?.nativeCompaction),
    rejectsAssistantFinalPrompt: false,
  };
  const warning = unreadableCompactionWarning(resolved, request.messages, {
    provider: resolved.provider,
    modelId,
  });
  const prepared = prepareNativeCompactionRequest(resolved, {
    messages: request.messages,
    providerOptions: request.providerOptions as Parameters<typeof prepareNativeCompactionRequest>[1]["providerOptions"],
  });
  return {
    messages: prepared.messages,
    providerOptions: prepared.providerOptions as ModelProviderOptions | undefined,
    warning,
  };
}

export function modelCacheProfile(
  model: LanguageModel,
  promptCache: AgentPromptCacheDefinition | undefined
): ModelCacheProfile | undefined {
  const { anthropicCache, gateway, nativeCompaction, provider } = resolveModelProfile(model, promptCache);
  const nativeKind: NativeCompactionKind | undefined =
    nativeCompaction === anthropicNativeCompaction
      ? "anthropic"
      : nativeCompaction === openaiNativeCompaction
        ? "openai"
        : undefined;
  if (gateway && promptCache !== undefined && provider !== "anthropic") {
    const id = typeof model === "string" ? model : model.modelId;
    throw new Error(
      `modelOptions.promptCache applies to Anthropic models and to models that teve calls directly, but "${id}" routes through AI Gateway, which manages its own prompt caching. Remove promptCache.`
    );
  }
  if (anthropicCache === undefined && !gateway && nativeKind === undefined) return undefined;
  return {
    gateway,
    provider,
    ...(anthropicCache !== undefined && { anthropicCache }),
    ...(nativeKind !== undefined && { nativeCompaction: nativeKind }),
  };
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
    ): string | SystemModelMessage[] => {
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
