import { type StateChange, type StateSnapshot } from "./session-state.js";
export declare class ActivityState {
    private base;
    private readonly slots;
    private committedAt;
    private through?;
    constructor(base: StateSnapshot, prior?: StateChange);
    run<T>(fn: () => T): T;
    private ensure;
    get<T>(name: string, initial: () => T): T;
    update<T>(name: string, initial: () => T, fn: (current: T) => T): void;
    private change;
    checkpoint(operation: number, part: number, streaming: boolean): Promise<{
        stateSnapshot: StateSnapshot;
        stateChange?: StateChange;
    } | undefined>;
    private initializations;
    finish(operation?: number, part?: number, safeOutput?: (value: unknown) => boolean): Promise<StateChange | undefined>;
}
export declare class WorkflowStepStateError extends Error {
    readonly fatal = true;
    constructor();
}
export declare function activeActivityState(): ActivityState;
export declare function withoutWorkflowStepState<T>(fn: () => T): T;
export declare function withActivityState<T extends object>(snapshot: StateSnapshot | undefined, operation: number | undefined, fn: (state?: ActivityState) => Promise<T>, prior?: StateChange): Promise<T & {
    stateChange?: StateChange;
}>;
