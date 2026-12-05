import type { JSONValue, ModelMessage } from "ai";
import type { AnthropicPromptCacheTtl, ModelProviderOptions } from "./prompt-cache.js";

export const CACHE_TTL_MS: Readonly<Record<AnthropicPromptCacheTtl, number>> = { "5m": 5 * 60_000, "1h": 60 * 60_000 };

export const KEEP_WARM_INTERVAL_MS: Readonly<Record<AnthropicPromptCacheTtl, number>> = {
  "5m": 4 * 60_000,
  "1h": 50 * 60_000,
};

export const KEEP_WARM_MAX_IDLE_MS: Readonly<Record<AnthropicPromptCacheTtl, number>> = {
  "5m": 60 * 60_000,
  "1h": 24 * 60 * 60_000,
};

export interface KeepWarmSettings {
  intervalMs: number;
  maxIdleMs: number;
  ttlMs: number;
}

export const TEVE_PROVIDER_OPTIONS = "teve";

export const keepWarmOptions = (own: ModelProviderOptions | undefined): ModelProviderOptions => ({
  ...own,
  [TEVE_PROVIDER_OPTIONS]: { keepWarm: true },
});

export const isKeepWarm = (params: { providerOptions?: Record<string, Record<string, JSONValue | undefined>> | undefined }) =>
  params.providerOptions?.[TEVE_PROVIDER_OPTIONS]?.keepWarm === true;

export function withoutTeveOptions<T extends { providerOptions?: Record<string, unknown> | undefined }>(params: T): T {
  if (params.providerOptions?.[TEVE_PROVIDER_OPTIONS] === undefined) return params;
  const { [TEVE_PROVIDER_OPTIONS]: _own, ...providerOptions } = params.providerOptions;
  return { ...params, providerOptions };
}

/**
 * The AI SDK requires an output limit of at least one. Middleware lowers it to zero in Anthropic
 * keep-warm requests.
 */
export const KEEP_WARM_MAX_OUTPUT_TOKENS = 1;

export function keepWarmBody(body: Record<string, unknown>): Record<string, unknown> {
  const config = body.output_config as { format?: unknown } | null | undefined;
  return { ...body, max_tokens: config?.format === undefined ? 0 : 1 };
}

/**
 * End a keep-warm request at the last user or tool message. Anthropic rejects a trailing assistant
 * message.
 */
export function withoutLastAnswer(messages: readonly ModelMessage[]): ModelMessage[] {
  const end = messages.findLastIndex((message) => message.role !== "assistant") + 1;
  return messages.slice(0, end);
}
