import { type StateChange, type StateSnapshot } from "./session-state.js";
export declare class ActivityState {
    private base;
    private readonly values;
    constructor(base: StateSnapshot, prior?: StateChange);
    run<T>(fn: () => T): T;
    get<T>(name: string, initial: () => T): T;
    set(name: string, value: unknown): void;
    change(): StateChange | undefined;
}
export declare class WorkflowStepStateError extends Error {
    readonly fatal = true;
    constructor();
}
export declare function activeActivityState(): ActivityState;
export declare function withoutWorkflowStepState<T>(fn: () => T): T;
export declare function withActivityState<T extends object>(snapshot: StateSnapshot | undefined, fn: (checkpoint: () => StateChange | undefined) => Promise<T>, prior?: StateChange): Promise<T & {
    stateChange?: StateChange;
}>;
