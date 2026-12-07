import type { JSONValue, LanguageModelMiddleware } from "ai";
import { createLogger } from "./sandbox/shims/logging.js";

const log = createLogger("thinking-binding");

type CallOptions = Parameters<NonNullable<LanguageModelMiddleware["transformParams"]>>[0]["params"];
type PromptMessage = CallOptions["prompt"][number];
type ProviderOptions = CallOptions["providerOptions"];
type JsonObject = { [key: string]: JSONValue | undefined };
type ThinkingBlockBinding = { prefixMismatchBehavior: "drop_block" };

const DROP_BLOCK: ThinkingBlockBinding = { prefixMismatchBehavior: "drop_block" };

/**
 * Anthropic models that use preserved thinking, where earlier thinking blocks
 * are cryptographically bound to the preceding system prompt, tools, and messages.
 */
const PRESERVED_THINKING_MODEL = /(?:^|\/)claude-(?:fable-5[.-][12]|opus-5[.-]5|sonnet-5[.-]5)(?:$|-)/i;
const BETWEEN_TOOLS_MODEL = /(?:^|\/)claude-sonnet-5[.-]5(?:$|-)/i;

const THINKING_SIGNATURE_ERROR =
  /(?:invalid\s+[`'"]?(?:signature|data)[`'"]?\s+in\s+[`'"]?(?:redacted_)?thinking[`'"]?\s+block|thinking[`'"]?\s+block.*bound to a different conversation)/i;

const BLOCK_BINDING_UNSUPPORTED_ERROR =
  /(?:thinking-binding-controls|block_binding|blockBinding|prefix_mismatch_behavior|prefixMismatchBehavior)/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * True when `model` is a preserved-thinking Anthropic model routed directly or
 * through the AI Gateway, where `providerOptions.anthropic.thinking.blockBinding`
 * is accepted with the `thinking-binding-controls-2026-08-01` beta header.
 */
export function supportsThinkingBlockBinding(model: { provider?: unknown; modelId?: unknown }): boolean {
  if (typeof model.provider !== "string" || typeof model.modelId !== "string") return false;
  const topLevelProvider = model.provider.toLowerCase().split(".")[0];
  const modelId = model.modelId.toLowerCase();
  if (topLevelProvider === "anthropic") return PRESERVED_THINKING_MODEL.test(modelId);
  if (topLevelProvider === "gateway") {
    return modelId.startsWith("anthropic/") && PRESERVED_THINKING_MODEL.test(modelId);
  }
  return false;
}

function explicitBlockBindingBehavior(providerOptions: ProviderOptions): unknown {
  const anthropic = providerOptions?.anthropic;
  if (!isRecord(anthropic) || !isRecord(anthropic.thinking) || !isRecord(anthropic.thinking.blockBinding)) {
    return undefined;
  }
  return anthropic.thinking.blockBinding.prefixMismatchBehavior;
}

function isCustomReasoningLevel(reasoning: CallOptions["reasoning"]): boolean {
  return reasoning !== undefined && reasoning !== "provider-default" && reasoning !== "none";
}

function withDefaultDropBlock(
  params: CallOptions,
  model: { provider?: unknown; modelId?: unknown }
): { params: CallOptions; injected: boolean } {
  if (!supportsThinkingBlockBinding(model)) return { params, injected: false };

  const anthropic = isRecord(params.providerOptions?.anthropic) ? params.providerOptions.anthropic : undefined;
  const existingThinking = isRecord(anthropic?.thinking) ? anthropic.thinking : undefined;

  // Respect an explicit blockBinding setting, and do not combine blockBinding with
  // `between_tools` or `disabled` thinking (Anthropic rejects those combinations).
  if (existingThinking !== undefined) {
    if ("blockBinding" in existingThinking) return { params, injected: false };
    if (existingThinking.type === "between_tools" || existingThinking.type === "disabled") {
      return { params, injected: false };
    }
  } else {
    // On Sonnet 5.5, top-level `reasoning: "none"` maps to `between_tools` inside
    // `@ai-sdk/anthropic` only when `providerOptions.anthropic.thinking` is unset.
    if (
      params.reasoning === "none" &&
      anthropic?.effort == null &&
      typeof model.modelId === "string" &&
      BETWEEN_TOOLS_MODEL.test(model.modelId)
    ) {
      return { params, injected: false };
    }
  }

  // When top-level `reasoning` (low..max) is used without explicit `thinking` or
  // `effort`, `@ai-sdk/anthropic` sets `thinking: { type: "adaptive", display: "summarized" }`
  // only while `anthropic.thinking` is nullish. Preserve that default alongside `blockBinding`.
  const thinking: JsonObject =
    existingThinking !== undefined
      ? { ...(existingThinking as JsonObject), blockBinding: DROP_BLOCK }
      : isCustomReasoningLevel(params.reasoning) && anthropic?.effort == null
        ? { type: "adaptive", display: "summarized", blockBinding: DROP_BLOCK }
        : { blockBinding: DROP_BLOCK };

  return {
    injected: true,
    params: {
      ...params,
      providerOptions: {
        ...params.providerOptions,
        anthropic: {
          ...(anthropic as Record<string, JSONValue> | undefined),
          thinking,
        },
      },
    },
  };
}

function stripPromptReasoning(prompt: CallOptions["prompt"]): {
  prompt: CallOptions["prompt"];
  removed: number;
} {
  let removed = 0;
  const next: PromptMessage[] = [];
  for (const message of prompt) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) {
      next.push(message);
      continue;
    }
    const content = message.content.filter((part) => {
      if (part.type === "reasoning") {
        removed += 1;
        return false;
      }
      return true;
    });
    if (content.length > 0) {
      next.push({ ...message, content });
    }
  }
  return removed === 0 ? { prompt, removed: 0 } : { prompt: next, removed };
}

function errorText(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (typeof current === "object") {
      const record = current as { message?: unknown; responseBody?: unknown; cause?: unknown };
      if (typeof record.message === "string") parts.push(record.message);
      if (typeof record.responseBody === "string") parts.push(record.responseBody);
      current = record.cause;
      continue;
    }
    break;
  }
  return parts.join("\n");
}

function errorStatus(error: unknown): number | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === "object") {
      const record = current as { statusCode?: unknown; status?: unknown; cause?: unknown };
      if (typeof record.statusCode === "number") return record.statusCode;
      if (typeof record.status === "number") return record.status;
      current = record.cause;
      continue;
    }
    break;
  }
  return undefined;
}

/**
 * Protects long-lived native sessions against Anthropic preserved-thinking
 * signature errors when instructions, tools, models, endpoints, or compacted
 * history change between turns.
 *
 * 1. Sets `thinking.blockBinding.prefixMismatchBehavior = "drop_block"` by
 *    default on preserved-thinking Anthropic models (unless the caller opted
 *    into a specific `blockBinding` or incompatible thinking mode).
 * 2. If any provider still rejects a prior thinking signature with HTTP 400
 *    (for example after switching models or endpoints mid-session), strips
 *    prior `reasoning` parts from `params.prompt` and retries once.
 */
export function thinkingBindingMiddleware(): LanguageModelMiddleware {
  // Carry caller options from `transformParams` to `wrapStream`/`wrapGenerate` per call.
  const callState = new WeakMap<CallOptions, { injected: boolean; originalProviderOptions: ProviderOptions }>();

  async function runWithRecovery<T>(
    first: () => PromiseLike<T>,
    retry: (params: CallOptions) => PromiseLike<T>,
    params: CallOptions
  ): Promise<T> {
    const state = callState.get(params);
    const callerBehavior = explicitBlockBindingBehavior(state?.originalProviderOptions ?? params.providerOptions);
    let current = params;
    let strippedReasoning = false;
    let strippedBlockBinding = false;

    for (let attempt = 0; ; attempt += 1) {
      try {
        return attempt === 0 ? await first() : await retry(current);
      } catch (error) {
        const status = errorStatus(error);
        if (status !== undefined && status !== 400) throw error;
        const text = errorText(error);

        if (
          callerBehavior !== "error" &&
          !strippedReasoning &&
          THINKING_SIGNATURE_ERROR.test(text)
        ) {
          const stripped = stripPromptReasoning(current.prompt);
          if (stripped.removed > 0) {
            strippedReasoning = true;
            current = { ...current, prompt: stripped.prompt };
            log.warn("Dropped invalid prior thinking blocks after a signature rejection and retried.", {
              removed: stripped.removed,
            });
            continue;
          }
          throw error;
        }

        if (
          state?.injected &&
          !strippedBlockBinding &&
          !THINKING_SIGNATURE_ERROR.test(text) &&
          BLOCK_BINDING_UNSUPPORTED_ERROR.test(text)
        ) {
          strippedBlockBinding = true;
          current = { ...current, providerOptions: state.originalProviderOptions };
          log.warn("Upstream rejected thinking block_binding controls; retrying without default blockBinding.");
          continue;
        }

        throw error;
      }
    }
  }

  return {
    specificationVersion: "v4",
    async transformParams({ params, model }) {
      const prepared = withDefaultDropBlock(params, model);
      callState.set(prepared.params, {
        injected: prepared.injected,
        originalProviderOptions: params.providerOptions,
      });
      return prepared.params;
    },
    wrapStream({ doStream, params, model }) {
      return runWithRecovery(doStream, (next) => model.doStream(next), params);
    },
    wrapGenerate({ doGenerate, params, model }) {
      return runWithRecovery(doGenerate, (next) => model.doGenerate(next), params);
    },
  };
}
