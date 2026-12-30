import type { SessionAuthContext } from "./channels/shims/channel.js";
import type { Principal } from "./vendor/eve/protocol/session-events/envelope.js";
export declare const TURN_STATE_QUERY = "turnState";
export type ActiveTurnWaitKind = "approval" | "question" | "sign_in" | "tasks";
export interface ActiveTurnTaskSummary {
    readonly id: string;
    readonly tool: string;
    readonly label?: string;
}
export interface ActiveTurnSnapshot {
    readonly status: "idle" | "running" | "paused";
    readonly turnId?: string;
    readonly caller?: Principal | null;
    readonly steeredBy?: readonly Principal[];
    readonly waitingOn?: readonly ActiveTurnWaitKind[];
    readonly workingTasks?: readonly ActiveTurnTaskSummary[];
    readonly truncated?: true;
}
export declare class TurnParticipants {
    readonly caller: Principal | null;
    readonly steeredBy: Principal[];
    constructor(auth: SessionAuthContext | null);
    join(auth: SessionAuthContext | null | undefined, kind?: "message" | "question-answer" | "context"): void;
}
