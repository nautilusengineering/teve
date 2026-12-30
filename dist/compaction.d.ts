import type { ModelMessage } from "ai";
import type { ModelReasoning } from "./define.js";
export declare const DEFAULT_COMPACTION_THRESHOLD = 0.9;
export declare const UNKNOWN_WINDOW_THRESHOLD = 100000;
export declare const CHECKPOINT_MARKER = "Summary of our conversation so far:";
export declare const RESUMPTION_MESSAGE = "Continue.";
export declare const HANDOFF_REQUEST = "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.\n\nInclude:\n\n- Current progress and key decisions made\n- Important context, constraints, or user preferences\n- What remains to be done, with clear next steps\n- Any critical data, examples, or references needed to continue\n\nBe concise, structured, and focused on helping the next LLM seamlessly continue the work. Write in the same language as the conversation. Do not continue the conversation, answer its questions, or invent facts. Only output the handoff summary.\n\nUpdate the previous checkpoint with the newer information in the conversation. If there is no previous checkpoint, create one from the conversation.\n\nMake completed work explicit so the next model does not repeat it. Keep completed work separate from current and remaining work, and do not describe completed work as pending unless later messages show it must be redone. Preserve exact file paths, function names, commands, error messages, identifiers, and measured values when they are needed to continue.\n\nLarge tool outputs are the main thing to compress: reduce each to the findings the next model needs \u2014 what was searched or read, what it established, and the exact identifiers involved \u2014 rather than reproducing the output. The next model cannot see the originals, so nothing it would need to act on may be lost.";
export declare const COMPACTION_STRATEGIES: readonly ["auto", "native", "text"];
export type CompactionStrategy = (typeof COMPACTION_STRATEGIES)[number];
export interface CompactionSettings {
    threshold: number;
    afterTurnThreshold?: number;
    backgroundThreshold?: number;
    model?: string;
    maxOutputTokens?: number;
    reasoning?: ModelReasoning;
    contextWindow?: number;
    summaryContextWindow?: number;
    strategy?: CompactionStrategy;
}
export type CompactionStage = "native" | "tail" | "text-tail" | "summary-only";
export interface CompactionState {
    inputTokens?: number;
    promptMessages?: number;
    estimateRatio?: number;
    lastStage?: CompactionStage;
}
export interface CompactionLimits {
    threshold: number;
    target: number;
    summary: number;
    background?: number;
}
export declare function compactionLimits(settings: CompactionSettings): CompactionLimits;
export declare function estimateTokens(value: unknown, scale?: number): number;
export declare function inputTokenCount(messages: readonly ModelMessage[], state: CompactionState, overhead?: number): number;
export declare function overflowLimits(messages: readonly ModelMessage[], state: CompactionState, limits: CompactionLimits, overhead: number): CompactionLimits;
export declare function shouldCompact(messages: readonly ModelMessage[], state: CompactionState, limits: CompactionLimits, overhead?: number): boolean;
export declare function withMeasurement(state: CompactionState, call: {
    inputTokens: number | undefined;
    prompt: readonly ModelMessage[];
    overhead?: number;
}): CompactionState;
/** The state after a compaction: the prompt changed, so the provider's count no longer applies. */
export declare function afterCompaction(state: CompactionState, stage: CompactionStage): CompactionState;
export declare function conversationTokens(messages: readonly ModelMessage[], state: CompactionState, overhead?: number): number;
export declare function startsWithMessages(messages: readonly ModelMessage[], prefix: readonly ModelMessage[]): boolean;
export interface PreparedCompaction {
    prefix: ModelMessage[];
    profile: string;
    outcome?: {
        messages: ModelMessage[];
        stage: CompactionStage;
    } | "failed";
}
export declare function carriedCompaction(prepared: PreparedCompaction | undefined, messages: readonly ModelMessage[]): {
    messages: ModelMessage[];
    stage: CompactionStage;
    profile: string;
    covers: number;
} | undefined;
type SummaryResponse = {
    text: string;
    finishReason: string;
};
export type Summarize = (prompt: {
    system: string;
    prompt: string;
}) => Promise<string | SummaryResponse>;
export declare class CompactionOverLimitError extends Error {
    name: string;
}
export declare function compactMessages(messages: readonly ModelMessage[], state: CompactionState, limits: CompactionLimits, summarize: Summarize, overhead?: number, options?: {
    idle?: boolean;
    legacy?: boolean;
    turnStart?: ModelMessage;
    overflow?: boolean;
}): Promise<{
    messages: ModelMessage[];
    stage: CompactionStage;
}>;
export declare function createCompactionPrompt(input: {
    messages: readonly ModelMessage[];
    previousCheckpoint: string | undefined;
    transcriptBudgetTokens?: number;
}): {
    system: string;
    prompt: string;
};
export {};
