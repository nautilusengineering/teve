import type { JSONValue } from "ai";
type StateSlot = readonly [version: number, value: JSONValue];
export type StateSnapshot = Readonly<Record<string, StateSlot>>;
export interface StateChange {
    readonly read: Readonly<Record<string, number>>;
    readonly write: Readonly<Record<string, JSONValue>>;
    readonly initialize?: true;
}
export interface StateReadResult {
    readonly teveStateRead: string;
    readonly output: unknown;
    readonly stateChange?: StateChange;
}
export declare function stateReadResult(result: unknown, runId: string, operation: number): result is StateReadResult;
export interface StateCommit {
    readonly operation: number;
    readonly part: number;
    readonly change: StateChange;
}
export type StateCommitResult = {
    status: "committed" | "stale";
    slots: StateSnapshot;
    through?: number;
} | {
    status: "closed";
} | {
    status: "rejected";
    message: string;
};
export declare const STATE_COMMIT_UPDATE = "teve.state.commit.v1";
export declare const STATE_MAX_REBASES = 24;
export declare const STATE_MAX_ACTIVE_OPERATIONS = 256;
export declare const STATE_TOOL_FAILURE = "TeveToolFailureWithState";
export declare const SESSION_STATE_MAX_SLOTS = 64;
export declare const SESSION_STATE_MAX_BYTES: number;
export declare const reservedStatePrefix: (name: string) => string | undefined;
export declare class SessionState {
    private state;
    constructor(state?: StateSnapshot);
    snapshot(): StateSnapshot;
    get(name: string): JSONValue | undefined;
    set(name: string, value: JSONValue): void;
    commitAuthored(change?: StateChange): void;
    select(names: readonly string[]): StateSnapshot;
    tryCommit(change: StateChange): StateCommitResult;
    commitPart(operation: {
        through: number;
    }, { part, change }: StateCommit): StateCommitResult;
    private commit;
}
export {};
