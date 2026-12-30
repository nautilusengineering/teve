import { type TokenUsage } from "../session-budget.js";
import type { ArtifactTarget } from "../tools/media-result.js";
import { type AgentManifest, type ClaudePromptPart, type TurnRef } from "../types.js";
import { type ClaudeCredentials } from "./credentials.js";
export interface ClaudeTurnInput {
    agent: string;
    turn: TurnRef;
    recordedManifest?: AgentManifest;
    claudeSession: string;
    promptId: string;
    prompt: ClaudePromptPart[];
    summarize?: boolean;
}
export interface ClaudeTurnResult {
    usage?: TokenUsage;
    text: string;
    silent?: boolean;
    contextTokens?: number;
    read?: string[];
}
export interface ClaudeUsage {
    input_tokens?: number | null;
    output_tokens?: number | null;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
}
export declare function inputTokens(...reports: (ClaudeUsage | undefined)[]): number | undefined;
export interface ClaudeSdk {
    query(params: {
        prompt: AsyncIterable<any>;
        options?: any;
    }): AsyncIterable<unknown> & {
        close?(): void;
    };
}
export interface ClaudeTurnDeps {
    manifest: AgentManifest;
    sdk?: () => Promise<ClaudeSdk>;
    env?: Record<string, string | undefined>;
    credentials?: ClaudeCredentials;
    artifacts?: ArtifactTarget;
}
declare const CLAUDE_EFFORTS: readonly ["low", "medium", "high", "xhigh", "max"];
export declare function claudeEffort(providerOptions: AgentManifest["providerOptions"]): (typeof CLAUDE_EFFORTS)[number] | undefined;
export declare const CLAUDE_TOOL_CONCURRENCY = 4;
export declare const QUEUED_TURN: {
    ms: number;
};
export declare const LIMITED = "ClaudeCodeLimit";
export declare const MAX_TURNS_WRAP_UP_PROMPT = "You reached the step limit for this turn. Stop calling tools and write your final answer now: summarize what you completed, include all relevant links or verdicts, and clearly state anything left unfinished.";
export declare const WORKFLOW_RPC_RETRY: {
    delaysMs: readonly number[];
};
export declare function isTransientWorkflowRpcError(error: unknown): boolean;
/** Update capacity errors are transient while other viewers or tools hold Update slots. */
export declare function isInFlightUpdateLimitError(error: unknown): boolean;
export declare function createLimiter(limit: number): <T>(run: () => Promise<T>) => Promise<T>;
export declare function retryWorkflowRpc<T>(op: () => Promise<T>, signal: AbortSignal, shouldRetry?: (error: unknown) => boolean, onRetry?: (error: unknown, attempt: number, delayMs: number) => void): Promise<T>;
export declare function loadSdk(): Promise<ClaudeSdk>;
export declare function runClaudeTurn(input: ClaudeTurnInput, deps: ClaudeTurnDeps): Promise<ClaudeTurnResult>;
export {};
