import type { TokenUsage } from "./session-budget.js";
export declare const MAX_MODEL_STREAM_ATTEMPTS: number;
export declare const MODEL_RECOVERY_STATE = "teve.model-recovery";
export type ModelAdjustment = {
    disabledSearch?: true;
    maxOutputTokens?: number;
};
export interface EmptyResponseNudge {
    reason: "empty" | "length";
    truncatedToolNames?: readonly string[];
}
export interface ModelRetryState {
    calls: number;
    spentUsage?: TokenUsage;
    emptyRetries: number;
    transientRetries: number;
    stallRetried?: true;
    gatewayTimeoutRetried?: true;
    imageStripped?: true;
    capRepairs?: number;
    sawOutput?: true;
    nudge?: EmptyResponseNudge;
    adjustment?: ModelAdjustment;
}
export type ModelRetryReason = {
    kind: "empty";
    nudge: EmptyResponseNudge;
} | {
    kind: "transient";
    stall?: boolean;
    gatewayTimeout?: boolean;
} | {
    kind: "image";
} | {
    kind: "search";
} | {
    kind: "cap";
    maxOutputTokens: number;
};
export declare function nextModelRetry(state: ModelRetryState, reason: ModelRetryReason): ModelRetryState | undefined;
export declare function readModelRetryState(checkpoint: unknown, attempt: number): {
    state: ModelRetryState;
    reset: boolean;
} | undefined;
export declare function afterLostModelAttempt(lastHeartbeat: unknown, initial?: ModelRetryState): {
    state: ModelRetryState;
    reset: boolean;
} | undefined;
export declare function retryDetails(state: ModelRetryState): {
    kind: string;
    state: ModelRetryState;
};
export declare function readRetryDetails(details: readonly unknown[] | null | undefined): ModelRetryState | undefined;
export declare function transientModelError(error: unknown): ModelRetryReason | undefined;
export declare function modelRetryDelay(error: unknown, transientRetries: number): number;
