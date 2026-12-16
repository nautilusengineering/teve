/** Every outcome a `session.ended` fact can carry, as a runtime list of {@link SessionOutcome} values. */
export const SESSION_OUTCOMES = [
    "completed",
    "failed",
];
/** Every outcome a `delivery.settled` fact can carry, as a runtime list of {@link DeliveryOutcome} values. */
export const DELIVERY_OUTCOMES = [
    "handled",
    "awaiting-input",
    "applied",
    "ignored",
    "refused",
    "failed",
];
/** Every outcome a `turn.settled` fact can carry, as a runtime list of {@link TurnOutcome} values. */
export const TURN_OUTCOMES = [
    "completed",
    "failed",
    "cancelled",
];
/** Every outcome a `model.settled` fact can carry, as a runtime list of {@link ModelOutcome} values. */
export const MODEL_OUTCOMES = [
    "completed",
    "failed",
    "interrupted",
    "abandoned",
];
/** Every outcome a `call.settled` fact can carry, as a runtime list of {@link CallOutcome} values. */
export const CALL_OUTCOMES = [
    "completed",
    "failed",
    "rejected",
    "interrupted",
    "abandoned",
];
/** Every outcome a `task.ended` fact can carry, as a runtime list of {@link TaskOutcome} values. */
export const TASK_OUTCOMES = [
    "completed",
    "failed",
    "cancelled",
];
/** Every outcome an `interaction.settled` fact can carry, as a runtime list of {@link InteractionOutcome} values. */
export const INTERACTION_OUTCOMES = [
    "accepted",
    "declined",
    "invalid",
    "failed",
    "withdrawn",
    "interrupted",
    "abandoned",
    "expired",
];
/** Every outcome a `response.settled` fact can carry, as a runtime list of {@link ResponseOutcome} values. */
export const RESPONSE_OUTCOMES = [
    "applied",
    "refused",
    "failed",
    "withdrawn",
    "abandoned",
    "expired",
];
/** Every outcome a `context.settled` fact can carry, as a runtime list of {@link ContextOutcome} values. */
export const CONTEXT_OUTCOMES = [
    "completed",
    "failed",
    "cancelled",
    "interrupted",
];
/** Each terminal's closed outcome set. A value outside it is a contract violation. */
export const TERMINAL_OUTCOMES = {
    "call.settled": CALL_OUTCOMES,
    "context.settled": CONTEXT_OUTCOMES,
    "delivery.settled": DELIVERY_OUTCOMES,
    "interaction.settled": INTERACTION_OUTCOMES,
    "model.settled": MODEL_OUTCOMES,
    "response.settled": RESPONSE_OUTCOMES,
    "session.ended": SESSION_OUTCOMES,
    "task.ended": TASK_OUTCOMES,
    "turn.settled": TURN_OUTCOMES,
};
/** Every fact type the session stream records, mapped to its {@link FactDescriptor}. */
export const FACT_CATALOG = {
    "call.requested": { family: "call", idField: "callId", role: "introduces" },
    "call.settled": { family: "call", idField: "callId", role: "terminal" },
    "call.started": { family: "call", idField: "callId", role: "updates" },
    "child.opened": { family: "child", idField: "sessionId", role: "introduces" },
    "child.sent": { family: "child", idField: "sessionId", role: "record" },
    "content.completed": { family: "content", idField: "partId", role: "complete" },
    "context.settled": { family: "context", idField: "changeId", role: "terminal" },
    "context.started": { family: "context", idField: "changeId", role: "introduces" },
    "data.emitted": { family: "data", idField: "", role: "record" },
    "delivery.admitted": { family: "delivery", idField: "deliveryId", role: "introduces" },
    "delivery.consumed": { family: "delivery", idField: "deliveryId", role: "updates" },
    "delivery.settled": { family: "delivery", idField: "deliveryId", role: "terminal" },
    "interaction.opened": { family: "interaction", idField: "interactionId", role: "introduces" },
    "interaction.settled": { family: "interaction", idField: "interactionId", role: "terminal" },
    "model.requested": { family: "model", idField: "runId", role: "introduces" },
    "model.retried": { family: "model", idField: "runId", role: "updates" },
    "model.settled": { family: "model", idField: "runId", role: "terminal" },
    "model.started": { family: "model", idField: "runId", role: "updates" },
    "response.admitted": { family: "response", idField: "responseId", role: "updates" },
    "response.settled": { family: "response", idField: "responseId", role: "terminal" },
    "response.submitted": { family: "response", idField: "responseId", role: "introduces" },
    "session.ended": { family: "session", idField: "", role: "terminal" },
    "session.started": { family: "session", idField: "", role: "introduces" },
    "task.ended": { family: "task", idField: "taskId", role: "terminal" },
    "task.started": { family: "task", idField: "taskId", role: "introduces" },
    "turn.paused": { family: "turn", idField: "turnId", role: "updates" },
    "turn.settled": { family: "turn", idField: "turnId", role: "terminal" },
    "turn.started": { family: "turn", idField: "turnId", role: "introduces" },
    "usage.recorded": { family: "usage", idField: "", role: "record" },
};
export const PROGRESS_CATALOG = {
    "call.input": { family: "call", idField: "callId" },
    "call.progress": { family: "call", idField: "callId" },
    "content.delta": { family: "content", idField: "partId" },
};
export function isFactType(type) {
    return typeof type === "string" && Object.hasOwn(FACT_CATALOG, type);
}
export function isProgressType(type) {
    return typeof type === "string" && Object.hasOwn(PROGRESS_CATALOG, type);
}
export function isTerminalType(type) {
    return typeof type === "string" && Object.hasOwn(TERMINAL_OUTCOMES, type);
}
export function isKnownOutcome(type, outcome) {
    return typeof outcome === "string" && TERMINAL_OUTCOMES[type].includes(outcome);
}
export function contentPhase(phase) {
    return phase === "reply" ? "reply" : "narration";
}
