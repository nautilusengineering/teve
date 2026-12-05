import { type ToolDefinition } from "../../../../sandbox/shims/tools.js";
/**
 * Input to the provided `web_fetch` tool: the `https:` URL to fetch, the format to return, and a
 * timeout in seconds.
 */
export interface WebFetchToolInput {
    format?: "markdown" | "text" | "html";
    timeout?: number;
    url: string;
}
/**
 * Result of the provided `web_fetch` tool: the fetched content, its content type, the URL, and
 * whether the content was truncated.
 */
export interface WebFetchToolOutput {
    content: string;
    contentType: string;
    truncated: boolean;
    url: string;
}
export declare const WEB_FETCH_INPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<WebFetchToolInput>;
export declare const WEB_FETCH_OUTPUT_SCHEMA: import("../../../../sandbox/shims/tools.js").ToolSchema<WebFetchToolOutput>;
/**
 * The provided `web_fetch` tool, which lets the agent fetch an `https:` URL and read its content as
 * Markdown, plain text, or HTML.
 */
export declare const webFetch: ToolDefinition<WebFetchToolInput, WebFetchToolOutput>;
export default webFetch;
