import { createOpenAI } from "@ai-sdk/openai";
/** Where the Codex CLI sends its model calls. OpenAI does not document the address. */
export declare const CHATGPT_CODEX_ENDPOINT = "https://chatgpt.com/backend-api/codex/responses";
type Fetch = typeof globalThis.fetch;
type ResponsesModel = ReturnType<ReturnType<typeof createOpenAI>["responses"]>;
type CallOptions = Parameters<ResponsesModel["doStream"]>[0];
/** A sign-in to a ChatGPT plan for one request. */
export interface ChatGptToken {
    token: string;
    accountId?: string;
}
/** A faster tier of a model, where the model has it. `priority` is the tier that ChatGPT calls Fast. */
export type ChatGptServiceTier = "priority" | "ultrafast";
export interface ChatGptSubscriptionModelOptions {
    model: string;
    /**
     * The token of a request. With `rejected`, the backend answered 401 to the token that `request` returned,
     * so return a refreshed one. The request is then sent once more.
     */
    getToken(request: {
        reason: "request" | "rejected";
        rejected?: string;
    }): Promise<ChatGptToken>;
    /** Default: the model's standard tier. A call's own `providerOptions.openai.serviceTier` wins. */
    serviceTier?: ChatGptServiceTier;
    /** Called with each response, before its body is read. The `x-codex-*` headers carry the limits of the plan. */
    onResponse?(response: {
        status: number;
        headers: Headers;
    }): void;
    originator?: string;
    endpoint?: string;
    fetch?: Fetch;
}
/**
 * Calls the Codex Responses backend using the worker's ChatGPT subscription credential. A rejected token
 * may be refreshed once.
 */
export declare function chatgptSubscriptionModel(options: ChatGptSubscriptionModelOptions): ResponsesModel;
/** A call as the Codex backend takes it: the system messages as `instructions`, no stored response, and no `maxOutputTokens`. */
export declare function codexCallOptions(call: CallOptions, serviceTier?: ChatGptServiceTier): CallOptions;
/** A `fetch` that sends a Responses request to the Codex backend with a plan's token, and asks for a new token once after a 401. */
export declare function codexFetch(options: Pick<ChatGptSubscriptionModelOptions, "getToken" | "onResponse" | "originator" | "endpoint" | "fetch">): Fetch;
/** The account of an access token, from its claim `chatgpt_account_id`. Undefined when the token has none. */
export declare function chatgptAccountId(accessToken: string): string | undefined;
export {};
