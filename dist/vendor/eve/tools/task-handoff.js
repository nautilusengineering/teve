const TASK_PROMOTION = Symbol.for("eve.tools.taskPromotion");
const TASK_PROMOTION_CANCEL = Symbol.for("eve.tools.taskPromotionCancel");
export function promoteToTask(input) {
    const promotion = {
        [TASK_PROMOTION]: true,
        ...(input.onCancel !== undefined && { [TASK_PROMOTION_CANCEL]: input.onCancel }),
        handoff: input.handoff,
        ...(input.preview !== undefined && { preview: input.preview }),
        workflowId: input.workflowId,
    };
    return promotion;
}
export function isTaskPromotion(value) {
    return (typeof value === "object" &&
        value !== null &&
        Reflect.get(value, TASK_PROMOTION) === true &&
        typeof Reflect.get(value, "workflowId") === "string");
}
export function readTaskPromotionCancel(promotion) {
    const callback = Reflect.get(promotion, TASK_PROMOTION_CANCEL);
    return typeof callback === "function" ? callback : undefined;
}
export async function cancelPromotedTasks(tasks) {
    await Promise.allSettled(tasks.map((task) => task.onCancel?.()));
}
