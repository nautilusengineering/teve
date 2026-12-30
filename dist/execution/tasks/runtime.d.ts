import * as wf from "@temporalio/workflow";
import type { JSONValue, ModelMessage } from "ai";
import type { RunToolInput } from "../../activities.js";
import type { ProgramHostAction } from "../code-mode/types.js";
import { ProgramTasks } from "../dynamic-workflow/program-tasks.js";
import type { FileRef, SessionSchedule, TurnIdentity } from "../../types.js";
import { type ListedTask, type TaskWaitResult } from "./render.js";
import { type AgentTask, type TaskCarry } from "./table.js";
import { type ChildAdmission, type ChildBinding, type ChildCall, type ChildSettlement, type ChildTurnAuth, type TaskEvent, type TaskOutcome, type TaskTarget } from "./types.js";
export declare function boundedOutcome(outcome: TaskOutcome, oneShot?: true): TaskOutcome;
export declare function reportChildOutcome(admitted: ChildAdmission, outcome: TaskOutcome, outputOf?: {
    callId: string;
}, usage?: ChildSettlement["usage"]): Promise<void>;
export declare class TaskRuntime {
    private readonly info;
    private readonly recordRemoteUsage?;
    private readonly table;
    private readonly results;
    private readonly offeredResults;
    private retainUnread;
    private readonly publish;
    hasStarted: boolean;
    private readonly pending;
    private readonly cleanup;
    private readonly remoteWaits;
    private readonly timers;
    private readonly pauses;
    private readonly oneShot;
    readonly programs: ProgramTasks;
    private programHistory;
    private callsThisTurn;
    private historyAtTurnStart;
    constructor(carried: TaskCarry | undefined, info: wf.WorkflowInfo, publish: (event: TaskEvent) => void, recordRemoteUsage?: ((usage: ChildSettlement["usage"]) => void) | undefined);
    beginTurn(recordedHistoryBytes?: number, retainUnread?: boolean): void;
    reserveProgramHistory(bytes: number): void;
    checkProgramCapacity(): void;
    working: () => boolean;
    ready: (identity?: TurnIdentity) => boolean;
    private visible;
    takeResults(identity?: TurnIdentity): ModelMessage[];
    commitResults(messages: Iterable<ModelMessage>): void;
    restoreUnreadResults(): void;
    private hasQueuedResult;
    private idleExpired;
    expired(binding: ChildBinding): void;
    private list;
    listedWorking(identity?: TurnIdentity): ListedTask[];
    note(identity: TurnIdentity, awaitingApproval?: ReadonlySet<string>): {
        role: "user";
        content: string;
    } | undefined;
    waitResult(identity: TurnIdentity, status: TaskWaitResult["status"]): TaskWaitResult;
    private owned;
    binding(input: {
        taskId?: string;
        callId?: string;
        childId?: string;
        owner: string;
        initiator?: string;
    }): {
        binding: ChildBinding;
        status: "working" | "idle";
    } | undefined;
    callProgramChild(target: TaskTarget, callId: string, input: Extract<ProgramHostAction, {
        kind: "agent";
    }>["input"], identity: TurnIdentity, request: RunToolInput, schedule?: SessionSchedule, startTask?: (taskId: string) => void, live?: ChildAdmission["live"], turnAuth?: () => ChildTurnAuth | undefined): Promise<JSONValue>;
    admit(target: TaskTarget, callId: string, input: {
        message: string;
        taskId?: string;
        model?: string;
        reasoning?: string;
        files?: readonly FileRef[];
        outputSchema?: Record<string, unknown>;
    }, identity: TurnIdentity, request: RunToolInput, schedule?: SessionSchedule, oneShot?: AgentTask, startTask?: (taskId: string) => void, live?: ChildAdmission["live"], turnAuth?: () => ChildTurnAuth | undefined): Promise<string>;
    private followRemote;
    private create;
    private open;
    private activeCall;
    private startCallTimer;
    pauseDeadline(call: ChildCall, requestId: string): void;
    resumeDeadline(call: ChildCall, requestId: string): void;
    hasLiveCall(call: ChildCall): boolean;
    liveCall(call: ChildCall): {
        name: string;
        owner: string;
        deadline: number;
    } | undefined;
    settle(result: ChildSettlement): ChildSettlement["usage"];
    private callResult;
    private recordResult;
    private end;
    private close;
    cancel(id: string, identity: TurnIdentity): string;
    stopWorking(reason: string): void;
    clear(reason: string): void;
    finish(): Promise<void>;
    canCarry(trim?: boolean): boolean;
    carry(trim?: boolean): {
        version: 1;
        idle: AgentTask[];
        started?: true;
        terminal: {
            taskId: string;
            outcome: "completed" | "cancelled" | "failed";
        }[];
    };
}
