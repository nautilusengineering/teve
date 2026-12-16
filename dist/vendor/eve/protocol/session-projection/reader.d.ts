import type { AskedCall, InteractionRow, SessionView } from "./tables.js";
export type { AskedCall };
export declare const SUPERSEDED_BY_MESSAGE = "superseded-by-message";
export declare function askedCall(view: SessionView, row: InteractionRow): AskedCall | undefined;
export declare function openRequests(view: SessionView | undefined): readonly InteractionRow[];
export declare function openSignIns(view: SessionView | undefined): readonly InteractionRow[];
export declare function promptQueueHead(view: SessionView, answered?: (interactionId: string) => boolean): InteractionRow | undefined;
