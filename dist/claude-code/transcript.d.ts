import type { ClaudeTranscriptLine } from "../types.js";
export interface SessionKey {
    projectKey: string;
    sessionId: string;
    subpath?: string;
}
export interface ToolUse {
    callId: string;
    name: string;
    input: unknown;
}
export declare function toolUses(line: ClaudeTranscriptLine): ToolUse[];
export declare function toolResultIds(line: ClaudeTranscriptLine): string[];
export declare function textOf(line: ClaudeTranscriptLine): string;
export declare function foldedMessage(line: ClaudeTranscriptLine): string | undefined;
export declare const lineBytes: (line: ClaudeTranscriptLine) => number;
export interface TranscriptOptions {
    loaded: ClaudeTranscriptLine[];
    dehydrate?(line: ClaudeTranscriptLine): Promise<ClaudeTranscriptLine>;
    send(lines: ClaudeTranscriptLine[], bytes: number): Promise<void>;
    onFailure(error: unknown): void;
    coalesceMs?: number;
}
export declare class WorkflowTranscript {
    private readonly options;
    private readonly lines;
    private readonly calls;
    private readonly users;
    private readonly folds;
    private readonly waiters;
    private held;
    private timer;
    private sending;
    private failed;
    private readonly coalesceMs;
    constructor(options: TranscriptOptions);
    all(): readonly ClaudeTranscriptLine[];
    /**
     * Whether the session holds a transcript to resume: one with a message in
     * it. Lines from before a crash can be queue operations alone, and Claude
     * Code refuses to resume those. Such a session starts again under the same ID.
     */
    get hasSession(): boolean;
    hasUser(uuid: string): boolean;
    folded(uuid: string): boolean;
    append(key: SessionKey, entries: ClaudeTranscriptLine[]): Promise<void>;
    load(key: SessionKey): Promise<ClaudeTranscriptLine[] | null>;
    flush(): Promise<void>;
    /**
     * Wait for the tool call's transcript entry to reach workflow history before executing it. On timeout
     * the call stays unexecuted.
     */
    barrier(callId: string, timeoutMs: number): Promise<void>;
    private release;
    private sendLines;
    private note;
}
