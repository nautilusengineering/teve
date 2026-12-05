type Format = "html" | "markdown" | "text";
export interface WebFetchInput {
    readonly format?: Format;
    readonly timeout?: number;
    readonly url: string;
}
interface WebFetchExecuteOptions {
    readonly abortSignal?: AbortSignal;
}
interface WebFetchResult {
    readonly content: string;
    readonly contentType: string;
    readonly url: string;
    readonly truncated: boolean;
}
export declare function executeWebFetchTool(args: WebFetchInput, options?: WebFetchExecuteOptions): Promise<WebFetchResult>;
export {};
