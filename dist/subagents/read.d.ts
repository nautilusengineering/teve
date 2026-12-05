import type { Client } from "@temporalio/client";
import type { TaskRuntime } from "../execution/tasks/runtime.js";
import { type EventsPage } from "../types.js";
type Lookup = Parameters<TaskRuntime["binding"]>[0];
type BoundTask = NonNullable<ReturnType<TaskRuntime["binding"]>>;
export interface TaskReadCursor {
    eventIndex: number;
    textOffset: number;
}
export interface TaskSnapshot {
    taskId: string;
    status: BoundTask["status"];
    events: EventsPage["events"];
    truncated: boolean;
    next?: TaskReadCursor;
}
export declare function boundTask(client: Client, parentWorkflowId: string, request: Lookup): Promise<BoundTask>;
export declare function readTaskSnapshot(client: Client, parentWorkflowId: string, request: Lookup & {
    taskId: string;
    cursor?: TaskReadCursor;
}): Promise<TaskSnapshot>;
export {};
