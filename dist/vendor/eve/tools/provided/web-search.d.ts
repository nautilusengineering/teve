import type { WebSearchFallbackProvider, WebSearchProvider } from "../../shared/web-search.js";
export type { WebSearchFallbackProvider, WebSearchProvider };
declare const WEB_SEARCH_TOOL_KIND = "eve:web-search-tool";
/**
 * Configuration accepted by {@link webSearch}: the provider to use when the agent model is routed
 * through AI Gateway.
 */
export type WebSearchToolInput = {
    /**
     * The model vendor's own hosted search: OpenAI's for OpenAI models, Anthropic's for Claude,
     * and Google Search grounding for Gemini 3 and later.
     */
    readonly provider: "native";
    /** Provider for Gateway models without native search. Without it, they don't get `web_search`. */
    readonly fallback?: WebSearchFallbackProvider;
} | {
    /** A search provider that AI Gateway runs for any Gateway model. */
    readonly provider: WebSearchFallbackProvider;
    readonly fallback?: never;
};
/**
 * Provider-managed web search configuration.
 *
 * Export this from `agent/tools/web_search.ts` to select the AI Gateway
 * search provider for that agent. Direct provider models continue to use
 * their native web search implementation.
 */
export interface WebSearchToolDefinition {
    readonly kind: typeof WEB_SEARCH_TOOL_KIND;
    readonly provider: WebSearchProvider;
    readonly fallback?: WebSearchFallbackProvider;
}
/**
 * Configures the framework-provided `web_search` tool.
 *
 * When no configuration file is present, eve uses Parallel for AI Gateway
 * models.
 *
 * @example
 * ```ts
 * // agent/tools/web_search.ts
 * import { webSearch } from "eve/tools/web_search";
 *
 * export default webSearch({ provider: "exa" });
 * ```
 */
export declare function webSearch(input: WebSearchToolInput): WebSearchToolDefinition;
export declare const WEB_SEARCH_TOOL_DESCRIPTION = "Search the web for real-time information. Use this to find up-to-date information about current events, recent developments, or topics that may have changed since the knowledge cutoff.";
export declare function resolveWebSearchActivityLabel(input: unknown): string;
export declare const defaultWebSearch: WebSearchToolDefinition;
export default defaultWebSearch;
export declare function isWebSearchToolDefinition(value: unknown): value is WebSearchToolDefinition;
