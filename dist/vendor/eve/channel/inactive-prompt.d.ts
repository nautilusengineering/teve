import type { Logger } from "../../../sandbox/shims/logging.js";
export declare const INACTIVE_REQUEST_NOTICE = "This request is no longer active. Send a new message to start again.";
export declare const INACTIVE_PROMPT_LABEL = "No longer active";
export interface InactivePromptRetirement {
    readonly retirePrompt: (label: string) => Promise<void>;
}
export type PromptResponse = {
    readonly outcome: "delivered";
} | {
    readonly outcome: "failed";
    readonly error: unknown;
} | {
    readonly outcome: "inactive";
    readonly retirement: Promise<void>;
};
export declare function respondOrRetireInactivePrompt(respond: () => Promise<unknown>, retirement: InactivePromptRetirement, log: Logger): Promise<PromptResponse>;
