export const HOOK_ACTION_SIGNAL = "hookAction";
const OPENING_EVENTS = new Set([
    "*",
    "session.started",
    "delivery.admitted",
    "turn.started",
    "delivery.consumed",
]);
const CLEAR_EVENTS = new Set([
    "*",
    "delivery.admitted",
    "context.started",
    "context.settled",
    "delivery.settled",
]);
const SESSION_END_EVENTS = new Set(["*", "session.ended"]);
export const hasOpeningHooks = (manifest) => manifest !== undefined && manifest.events.some((key) => OPENING_EVENTS.has(key));
export const hasClearHooks = (manifest) => manifest !== undefined && manifest.events.some((key) => CLEAR_EVENTS.has(key));
export const hasSessionEndHooks = (manifest) => manifest !== undefined && manifest.events.some((key) => SESSION_END_EVENTS.has(key));
