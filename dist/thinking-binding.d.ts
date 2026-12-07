import type { LanguageModelMiddleware } from "ai";
/**
 * True when `model` is a preserved-thinking Anthropic model routed directly or
 * through the AI Gateway, where `providerOptions.anthropic.thinking.blockBinding`
 * is accepted with the `thinking-binding-controls-2026-08-01` beta header.
 */
export declare function supportsThinkingBlockBinding(model: {
    provider?: unknown;
    modelId?: unknown;
}): boolean;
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
export declare function thinkingBindingMiddleware(): LanguageModelMiddleware;
