import type { JSONValue } from "ai";
type StateSlot = readonly [version: number, value: JSONValue];
export type StateSnapshot = Readonly<Record<string, StateSlot>>;
export interface StateChange {
    readonly read: Readonly<Record<string, number>>;
    readonly write: Readonly<Record<string, JSONValue>>;
}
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
    private commit;
}
export {};
