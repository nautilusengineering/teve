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
    settled?: Promise<JSONValue>;
}
export declare class ProgramTasks {
    private readonly publish;
    private readonly result;
    private readonly running;
    constructor(publish: (event: TaskEvent) => void, result: (task: ProgramTask, status: "completed" | "failed", output: unknown, cancelled?: true) => void);
    finish(): Promise<void>;
    get size(): number;
    listed(identity?: TurnIdentity): ListedTask[];
    private owned;
    cancel(id: string, identity: TurnIdentity): boolean;
    stopForeground(): void;
    stopAll(reason: string): void;
    private stop;
    run(name: string, callId: string, identity: TurnIdentity, options: ProgramOptions & {
        label?: string;
    }, drive: (programId: string, progress: (update: JSONValue) => void) => Promise<JSONValue>, startTask?: (taskId: string) => void): Promise<JSONValue>;
}
export {};
