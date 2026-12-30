import type { SessionAuthContext } from "../../channels/shims/channel.js";
import type { ChildBinding, ChildSettlement, RemoteSession, TaskTarget } from "./types.js";
export declare const MAX_WORKING_TASKS = 32;
export declare const MAX_OUTSTANDING_CALLS = 4;
export declare const MAX_IDLE_TASKS = 10;
export declare const MAX_TASK_CARRY_BYTES: number;
export declare function sameTaskAuthScope(left: SessionAuthContext, right: SessionAuthContext): boolean;
export declare function taskOwner(auth: SessionAuthContext | null): string;
export declare function sameChild(a: ChildBinding, b: ChildBinding | undefined | null): boolean;
interface TaskCall {
    callId: string;
    sequence: number;
    deadline: number;
}
export interface AgentTask {
    binding: ChildBinding;
    target: Pick<TaskTarget, "name" | "agent">;
    streamParent?: string;
    label?: string;
    owner: string;
    initiator: string;
    sequence: number;
    touched: number;
    opened: boolean;
    oneShot?: true;
    remoteHttp?: true;
    remote?: RemoteSession & {
        next: number;
    };
    calls: TaskCall[];
}
type TerminalTask = {
    taskId: string;
    outcome: "completed" | "cancelled" | "failed";
};
export interface TaskCarry {
    version: 1;
    idle: AgentTask[];
    started?: true;
    terminal: TerminalTask[];
}
export declare class TaskTable {
    private readonly tasks;
    private readonly terminal;
    constructor(from?: TaskCarry);
    get(taskId: string): AgentTask | undefined;
    owned(taskId: string, owner: string, initiator: string, name?: string): AgentTask | undefined;
    working(): AgentTask[];
    idle(): AgentTask[];
    admit(task: AgentTask, callId: string, deadline: number): TaskCall;
    settle(result: ChildSettlement, now: number): AgentTask | undefined;
    end(task: AgentTask, outcome: TerminalTask["outcome"]): TaskCall[];
    evictionCandidates(): AgentTask[];
    carry(trim?: boolean): TaskCarry;
    canCarry(trim?: boolean): boolean;
    clearHistory(): void;
}
export {};
