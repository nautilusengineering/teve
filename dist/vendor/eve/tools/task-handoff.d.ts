import type { Clearance } from "../harness/clearance.js";
import type { JsonObject } from "../shared/json.js";
declare const TASK_PROMOTION: unique symbol;
declare const TASK_PROMOTION_CANCEL: unique symbol;
export type TaskPromotionCancel = () => Promise<void> | void;
export interface TaskPromotion {
    readonly [TASK_PROMOTION]: true;
    readonly [TASK_PROMOTION_CANCEL]?: TaskPromotionCancel;
    readonly handoff: JsonObject;
    readonly preview?: string;
    readonly workflowId: string;
}
export interface PromotedTaskCall {
    readonly callId: string;
    readonly clearance: Clearance;
    readonly handoff: JsonObject;
    readonly input: unknown;
    readonly onCancel?: TaskPromotionCancel;
    readonly preview?: string;
    readonly toolName: string;
    readonly workflowId: string;
}
export declare function promoteToTask<TOutput = TaskPromotion>(input: {
    readonly handoff: JsonObject;
    readonly onCancel?: TaskPromotionCancel;
    readonly preview?: string;
    readonly workflowId: string;
}): TOutput;
export declare function isTaskPromotion(value: unknown): value is TaskPromotion;
export declare function readTaskPromotionCancel(promotion: TaskPromotion): TaskPromotionCancel | undefined;
export declare function cancelPromotedTasks(tasks: readonly PromotedTaskCall[]): Promise<void>;
export {};
