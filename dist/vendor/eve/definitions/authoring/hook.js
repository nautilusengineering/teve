/**
 * Which handlers may continue a turn with `ctx.continue()`, by event key. Total over every
 * key, so a new hook event doesn't compile until it chooses.
 */
export const HOOK_CONTINUE_KEYS = {
    "*": true,
    "call.input": false,
    "call.progress": false,
    "call.requested": false,
    "call.settled": false,
    "call.started": false,
    "child.opened": false,
    "content.completed": false,
    "content.delta": false,
    "context.settled": false,
    "context.started": false,
    "delivery.admitted": false,
    "delivery.consumed": false,
    "delivery.settled": false,
    "interaction.opened": false,
    "interaction.settled": false,
    "model.requested": false,
    "model.retried": false,
    "model.settled": false,
    "model.started": false,
    "response.admitted": false,
    "response.settled": false,
    "response.submitted": false,
    "session.ended": false,
    "session.started": false,
    "task.ended": false,
    "task.started": false,
    "turn.paused": false,
    "turn.settled": true,
    "turn.started": false,
    "usage.recorded": false,
};
/**
 * Defines a hook. Each handler runs once for each matching fact a commit carries, before the next
 * model call. A handler can call `ctx.cancel`, `ctx.end`, `ctx.continue` from `turn.settled`, or
 * an external service. Pass `ctx.occurrence.idempotencyKey` to services that support idempotency.
 * A retry does not run handlers again for facts already published. A handler that throws during a
 * turn fails the turn; catch optional errors.
 *
 * ```ts
 * export default defineHook({
 *   events: {
 *     async "model.settled"(_event, ctx) {
 *       if (spentUsd(ctx.view) <= 50) return;
 *       ctx.cancel("Session budget exceeded.");
 *     },
 *   },
 * });
 * ```
 */
export function defineHook(definition) {
    assertHookForm(definition, "defineHook()");
    return definition;
}
export function assertHookForm(value, subject) {
    if (typeof value !== "object" || value === null) {
        throw new Error(`${subject} takes an object with events handlers.`);
    }
    const { events, ...rest } = value;
    const extra = Object.keys(rest).filter((key) => key !== "kind");
    if (extra.length > 0) {
        throw new Error(`${subject} takes only events handlers; unknown key(s): ${extra.join(", ")}. A hook acts on a condition from a handler, such as "*", with ctx.cancel.`);
    }
    if (typeof events !== "object" || events === null) {
        throw new Error(`${subject} requires events: an object of handlers keyed by event type.`);
    }
}
