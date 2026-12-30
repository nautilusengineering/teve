import type { ErrorInfo, Principal } from "../session-events/envelope.js";
import type { Capability } from "../session-events/families/call.js";
import type { InteractionOutcome } from "../session-events/families/interaction.js";
import type { Answer } from "../session-events/families/response.js";
import { waiting, type Waiting } from "./selectors.js";
export { waiting, type Waiting };
import type { CallRow, DeliveryRow, Interaction, InteractionRow, PartRow, SessionView, TaskRow, TurnRow } from "./tables.js";
export type { Interaction };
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
export declare function queue(view: SessionView): readonly DeliveryRow[];
export declare function idle(view: SessionView): boolean;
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
export declare function callTask(view: SessionView, entry: CallRow): string | undefined;
export declare function partTurn(view: SessionView, row: PartRow): string | undefined;
export interface RunPlace {
    readonly turnId: string;
    readonly stepIndex: number;
}
export declare function runPlace(view: SessionView, runId: string | undefined): RunPlace | undefined;
export declare function partPlace(view: SessionView, row: {
    readonly runId?: string;
    readonly turnId?: string;
    readonly introducedAt?: number;
}): RunPlace | undefined;
export declare function turnStepAt(view: SessionView, turnId: string, position?: number): number;
export declare function callPlace(view: SessionView, callId: string): RunPlace | undefined;
type InteractionPlace = Pick<Interaction, "turnId" | "stepIndex" | "taskId">;
export declare function interactionPlace(view: SessionView, row: InteractionRow): InteractionPlace;
export declare function interaction(view: SessionView, interactionId: string): Interaction | undefined;
export declare function decidingAnswer(row: InteractionRow): Answer | undefined;
export declare function responderOf(view: SessionView, responseId: string): Principal | undefined;
/** How a sign-in's end reads to a person: connected, or why it didn't. */
export declare function signInEnding(outcome: InteractionOutcome): "connected" | "declined" | "failed" | "timed out" | "cancelled";
