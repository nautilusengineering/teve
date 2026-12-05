import type { CallRow, ChangeRow, ChildRow, DeliveryRow, InteractionRow, PartRow, ResponseRow, RunRow, SessionView, TaskRow, TurnRow } from "./tables.js";
export type Family = "turn" | "run" | "change" | "call" | "task" | "interaction" | "response" | "delivery" | "child" | "part";
export interface Ref {
    readonly family: Family;
    readonly id: string;
}
interface Rows {
    readonly turn: TurnRow;
    readonly run: RunRow;
    readonly change: ChangeRow;
    readonly call: CallRow;
    readonly task: TaskRow;
    readonly interaction: InteractionRow;
    readonly response: ResponseRow;
    readonly delivery: DeliveryRow;
    readonly child: ChildRow;
    readonly part: PartRow;
}
declare const TABLES: {
    readonly call: "calls";
    readonly change: "changes";
    readonly child: "children";
    readonly delivery: "deliveries";
    readonly interaction: "interactions";
    readonly part: "parts";
    readonly response: "responses";
    readonly run: "runs";
    readonly task: "tasks";
    readonly turn: "turns";
};
export declare function tableOf(family: Family): (typeof TABLES)[Family];
export declare function rowOf<F extends Family>(view: SessionView, family: F, id: string): Rows[F] | undefined;
export declare function refOf(keyed: Readonly<Record<string, string>> | undefined): Ref | undefined;
export declare function parentOf(view: SessionView, ref: Ref): Ref | undefined;
export declare function ancestors(view: SessionView, ref: Ref): Ref[];
export declare function ownerOf(view: SessionView, ref: Ref, family: Family): string | undefined;
export declare function isOpen(view: SessionView, ref: Ref): boolean;
export declare function openUnder(view: SessionView, owner: Ref | "session"): Ref[];
export declare function scopeOf(view: SessionView, ref: Ref): {
    turnId?: string;
    taskId?: string;
    runId?: string;
    changeId?: string;
};
export declare function turnOf(view: SessionView, ref: Ref): string | undefined;
export {};
