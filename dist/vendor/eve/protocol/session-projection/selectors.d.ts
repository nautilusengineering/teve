import type { ErrorInfo } from "../session-events/envelope.js";
import type { Capability } from "../session-events/families/call.js";
import type { InteractionSubject } from "../session-events/families/interaction.js";
import type { CallRow, ChangeRow, DeliveryRow, InteractionRow, PartRow, ResponseRow, RunRow, SessionView, TaskRow, TurnRow } from "./tables.js";
export declare function activeTurn(view: SessionView): TurnRow | undefined;
export declare function conversation(view: SessionView): readonly TurnRow[];
export declare function reply(view: SessionView, turnId: string): readonly PartRow[];
export declare function replyText(view: SessionView, turnId: string): string | undefined;
export declare function interactionBatches(view: SessionView, options?: {
    readonly signIns?: boolean;
}): readonly (readonly InteractionRow[])[];
export declare function failure(view: SessionView, turnId?: string): ErrorInfo | undefined;
export declare function callOutputSource(view: SessionView, callId: string): CallRow | undefined;
export declare function isWorking(view: SessionView, taskId: string): boolean;
export declare function tasks(view: SessionView, filter?: {
    readonly status?: "working" | "idle" | "ended";
}): readonly TaskRow[];
export declare function openInteractions(view: SessionView, filter?: {
    readonly kind?: string;
    readonly about?: InteractionSubject;
}): readonly InteractionRow[];
export declare function answeredInteractionIds(view: SessionView): ReadonlySet<string>;
export declare function queue(view: SessionView): readonly DeliveryRow[];
export declare function idle(view: SessionView): boolean;
export type Waiting = {
    readonly on: "session";
} | {
    readonly on: "interaction";
    readonly interactions: readonly InteractionRow[];
} | {
    readonly on: "work";
    readonly calls: readonly CallRow[];
    readonly tasks: readonly TaskRow[];
};
export declare function waiting(view: SessionView, turnId: string): Waiting | undefined;
export declare function ownApproval(view: SessionView, callId: string): InteractionRow | undefined;
/**
 * Where a call stands, for a display: `requested` until the session starts it, `approval` while
 * its own approval is open, `running`, `blocked` while its work waits on an interaction, then how it
 * ended. A call interrupted or abandoned reads as `cancelled`; an outcome a newer writer adds
 * reads as `failed`.
 */
export type CallState = "requested" | "approval" | "running" | "blocked" | "completed" | "failed" | "rejected" | "cancelled";
export declare function callState(view: SessionView, callId: string): CallState | undefined;
export declare function callLabel(row: Pick<CallRow, "capability"> & Partial<Pick<CallRow, "status" | "label">>, preview?: {
    readonly label?: string;
}): string;
/**
 * Whether readers showing activity show a call, from its capability or observation: not eve's task
 * controls, and not a call whose tool set `label: false`.
 */
export declare function showsActivity(call: Pick<Capability, "kind" | "hidden">): boolean;
export type Activity = {
    readonly kind: "idle";
} | {
    readonly kind: "thinking";
} | {
    readonly kind: "calling";
    readonly names: readonly string[];
} | {
    readonly kind: "waiting-on-interaction";
    readonly interactions: readonly InteractionRow[];
} | {
    readonly kind: "waiting-on-tasks";
    readonly tasks: readonly TaskRow[];
} | {
    readonly kind: "compacting";
};
export declare function activity(view: SessionView, filter?: {
    readonly turnId?: string;
}): Activity;
export declare function callRun(view: SessionView, entry: CallRow): string | undefined;
export declare function callTurn(view: SessionView, entry: CallRow): string | undefined;
export declare function callTask(view: SessionView, entry: CallRow): string | undefined;
export declare function runTurn(view: SessionView, runId: string): string | undefined;
export declare function partTurn(view: SessionView, row: PartRow): string | undefined;
export interface OpenWork {
    readonly calls: readonly CallRow[];
    readonly runs: readonly RunRow[];
    readonly changes: readonly ChangeRow[];
    readonly deliveries: readonly DeliveryRow[];
    readonly tasks: readonly TaskRow[];
    readonly interactions: readonly InteractionRow[];
    readonly responses: readonly ResponseRow[];
}
export interface InteractionOwner {
    readonly turnId?: string;
    readonly taskId?: string;
    readonly runId?: string;
    readonly changeId?: string;
}
export declare function interactionOwner(view: SessionView, entry: InteractionRow): InteractionOwner;
export declare function openWork(view: SessionView, owner: {
    readonly runId: string;
} | {
    readonly changeId: string;
} | {
    readonly turnId: string;
} | {
    readonly taskId: string;
} | {
    readonly session: true;
}): OpenWork;
export declare function subjectTurn(view: SessionView, entry: InteractionRow): string | undefined;
