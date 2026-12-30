import * as wf from "@temporalio/workflow";
import type { JSONValue } from "ai";
import type { TurnIdentity } from "../../types.js";
import type { ListedTask } from "../tasks/render.js";
import type { TaskEvent } from "../tasks/types.js";
import type { ProgramOptions } from "../code-mode/tool.js";
interface ProgramTask {
    id: string;
    name: string;
    label?: string;
    owner: string;
    initiator: string;
    background: boolean;
    scope: wf.CancellationScope;
    reason?: string;
    settled?: Promise<unknown>;
    detach?: () => void;
    interruptOnSteer: boolean;
}
export declare class ProgramTasks {
    private readonly publish;
    private readonly result;
    private readonly running;
    constructor(publish: (event: TaskEvent) => void, result: (task: ProgramTask, status: "completed" | "failed", output: unknown, cancelled?: true) => void);
    finish(): Promise<void>;
    get size(): number;
    approvalState(id: string): "background" | "detachable" | undefined;
    listed(identity?: TurnIdentity): ListedTask[];
    private owned;
    cancel(id: string, identity: TurnIdentity): boolean;
    steer(canBackground: boolean): void;
    stopAll(reason: string): void;
    private stop;
    run<T>(name: string, callId: string, identity: TurnIdentity, options: (ProgramOptions | {
        mode: "tool";
    }) & {
        label?: string;
    }, drive: (programId: string, progress: (update: JSONValue) => void, taskId: string) => Promise<T>, startTask?: (taskId: string) => void, project?: (output: T) => {
        client: unknown;
        model: unknown;
        label?: string;
    }): Promise<T | string | null>;
}
export {};
