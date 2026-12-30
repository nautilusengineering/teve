import type { InteractionRow, SessionView } from "../../protocol/session-projection/tables.js";
import { type TaskRef } from "./ids.js";
import { type Task } from "./protocol.js";
export declare function readSessionView(sessionId: string): Promise<SessionView>;
export declare function followSessionView(sessionId: string, signal: AbortSignal): AsyncGenerator<SessionView, void, undefined>;
export interface ProjectTaskOptions {
    readonly historyLength?: number;
    readonly includeArtifacts?: boolean;
    readonly toolActivity?: boolean;
    readonly failureText?: (failure: A2aFailure) => string;
}
/** A failure as a channel's `failureText` receives it. */
export interface A2aFailure {
    /** eve's error code, such as `MODEL_FAILED`, or `DELIVERY_FAILED` for a message that failed before its turn ran. */
    readonly code: string;
    /** The whole error message, which can carry internals such as an upstream page. */
    readonly message: string;
    /** The support id the server's logs carry the error under. */
    readonly id?: string;
}
export declare function projectTask(view: SessionView, ref: TaskRef, options?: ProjectTaskOptions): Task;
export declare function submittedTask(ref: TaskRef): Task;
export declare function openPromptsForTurn(view: SessionView, turnId: string): readonly InteractionRow[];
export declare function failureText(message: string | undefined, id?: string): string;
export interface ContextTask {
    readonly ref: TaskRef;
    readonly task: Task;
    readonly at: number;
    readonly seq: number;
}
export declare function contextBusy(view: SessionView, sessionId: string): boolean;
export declare function contextTasks(view: SessionView, sessionId: string, options?: ProjectTaskOptions): readonly ContextTask[];
export declare function compareContextTasks(a: Pick<ContextTask, "at" | "seq">, b: Pick<ContextTask, "at" | "seq">): number;
export declare function hasRead(view: SessionView, deliveryId: string): boolean;
export declare function answerTurnedDown(view: SessionView, deliveryId: string): boolean;
export declare function reachedTask(view: SessionView, task: TaskRef, deliveryId: string): TaskRef;
export declare function hasDelivery(view: SessionView, deliveryId: string): boolean;
