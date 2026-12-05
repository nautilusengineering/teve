import type { StoredLine } from "../session-events/envelope.js";
import type { SessionPreviews, SessionView } from "./tables.js";
export type Retention = "complete" | "operational";
export interface FoldOptions {
    readonly retention?: Retention;
    readonly keep?: (table: TableName, id: string) => boolean;
}
export type TableName = "deliveries" | "turns" | "runs" | "parts" | "calls" | "tasks" | "interactions" | "responses" | "children" | "changes";
export declare function emptySessionView(): SessionView;
export declare function emptyPreviews(): SessionPreviews;
export declare function foldLine(view: SessionView, line: StoredLine, position: number, options?: FoldOptions & {
    readonly previews?: SessionPreviews;
}): void;
export declare function foldLines(view: SessionView, lines: Iterable<StoredLine>, startPosition: number, options?: FoldOptions & {
    readonly previews?: SessionPreviews;
}): void;
/** One event as a reader received it back: the record, and where its line put it. */
export interface ReceivedEvent {
    readonly type: string;
    readonly data?: unknown;
    readonly scope?: unknown;
    readonly meta: {
        readonly position: {
            readonly line: number;
            readonly index: number;
        };
        readonly at: string;
        readonly endOfLine?: boolean;
    };
}
export declare function foldEvents<TEvent extends ReceivedEvent>(view: SessionView, events: readonly TEvent[], options?: FoldOptions & {
    readonly previews?: SessionPreviews;
}): readonly TEvent[];
export declare function viewOfEvents(events: readonly ReceivedEvent[]): {
    readonly view: SessionView;
    readonly previews: SessionPreviews;
};
export declare function copyView(view: SessionView): SessionView;
export declare function foldReceivedEvent(view: SessionView, event: {
    readonly type: string;
    readonly meta?: Partial<ReceivedEvent["meta"]>;
}, previews?: SessionPreviews): void;
