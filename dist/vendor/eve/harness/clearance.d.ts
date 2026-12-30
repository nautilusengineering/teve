import type { ClearedBy } from "../protocol/session-events/families/call-types.js";
import type { SessionView } from "../protocol/session-projection/tables.js";
declare const clearanceBrand: unique symbol;
export interface Clearance {
    readonly callId: string;
    readonly clearedBy?: ClearedBy;
    readonly [clearanceBrand]: true;
}
export declare function mintClearance(callId: string, clearedBy?: ClearedBy): Clearance;
export declare function approvedClearance(view: SessionView, callId: string): Clearance | undefined;
export declare function requireClearance(clearance: Clearance, callId: string): void;
export {};
