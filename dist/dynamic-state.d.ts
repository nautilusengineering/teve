import type { AgentManifest, DynamicMemoBank, DynamicStepDelta } from "./types.js";
export declare const DYNAMIC_FRAME_BYTES: number;
export declare const DYNAMIC_RESULT_BYTES: number;
export declare const DYNAMIC_CARRY_BYTES: number;
export declare const DYNAMIC_TURN_BYTES: number;
export declare const DYNAMIC_RUN_BYTES: number;
/** Trim only the state that dynamic definitions add to continue-as-new. */
export declare function carriedDynamicMemos(bank: DynamicMemoBank | undefined, limit?: number): DynamicMemoBank | undefined;
export declare const DYNAMIC_SNAPSHOT_PAGED = "teve.dynamic.snapshot.paged";
export declare const DYNAMIC_SNAPSHOT_LIMIT = "The dynamic step snapshot exceeds its 1 MiB limit.";
export interface DynamicPageCursor {
    index: number;
    offset: number;
}
export interface DynamicPage {
    json: string;
    next?: DynamicPageCursor;
}
export declare function dynamicPage(values: readonly unknown[], cursor?: DynamicPageCursor): DynamicPage;
export declare function stepDelta(previous: AgentManifest, next: AgentManifest): DynamicStepDelta;
export declare function applyStepDelta(previous: AgentManifest, snapshotId: string, delta: DynamicStepDelta): AgentManifest;
