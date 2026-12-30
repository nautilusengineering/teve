export declare const MAX_MODEL_STREAM_ATTEMPTS: number;
export interface EmptyResponseNudge {
    reason: "empty" | "length";
    truncatedToolNames?: readonly string[];
}
interface ModelRetryState {
    emptyRetries: number;
    transientRetries: number;
    nudge?: EmptyResponseNudge;
}
export declare function readModelRetryState(checkpoint: unknown): ModelRetryState;
export declare function nextModelRetry(state: ModelRetryState, nudge: EmptyResponseNudge | undefined): ModelRetryState | undefined;
export {};
