import { toolLabel } from "../../../../sandbox/shims/tools.js";
import { frameworkTool } from "../../../../sandbox/shims/tools.js";
const WEB_SEARCH_TOOL_KIND = "eve:web-search-tool";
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
export function webSearch(input) {
    return frameworkTool({
        kind: WEB_SEARCH_TOOL_KIND,
        provider: input.provider,
        ...(input.fallback !== undefined && { fallback: input.fallback }),
    });
}
export const WEB_SEARCH_TOOL_DESCRIPTION = "Search the web for real-time information. Use this to find up-to-date information about current events, recent developments, or topics that may have changed since the knowledge cutoff.";
export function resolveWebSearchActivityLabel(input) {
    if (input === null || typeof input !== "object")
        return "Search";
    const record = input;
    const action = record.action;
    const providerAction = action !== null && typeof action === "object" ? action : undefined;
    const queries = providerAction?.queries;
    const providerDetail = Array.isArray(queries)
        ? queries.find((query) => typeof query === "string")
        : (providerAction?.query ?? providerAction?.url ?? providerAction?.pattern);
    return toolLabel("Search", record.query ?? record.objective ?? record.search_query ?? record.searchQuery ?? providerDetail);
}
export const defaultWebSearch = webSearch({ provider: "parallel" });
export default defaultWebSearch;
export function isWebSearchToolDefinition(value) {
    return (typeof value === "object" &&
        value !== null &&
        value.kind === WEB_SEARCH_TOOL_KIND);
}
