import type { InteractionSubject } from "../session-events/families/interaction.js";
import type { CallRow, ChangeRow, DeliveryRow, InteractionRow, ResponseRow, RunRow, SessionView, TaskRow, TurnRow } from "./tables.js";
export declare function activeTurn(view: SessionView): TurnRow | undefined;
export declare function openInteractions(view: SessionView, filter?: {
    readonly kind?: string;
    readonly about?: InteractionSubject;
}): readonly InteractionRow[];
export declare function answeredInteractionIds(view: SessionView): ReadonlySet<string>;
export declare function callRun(view: SessionView, entry: CallRow): string | undefined;
export declare function callTurn(view: SessionView, entry: CallRow): string | undefined;
export declare function runTurn(view: SessionView, runId: string): string | undefined;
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
