import { EveError } from "../../vendor/eve/shared/eve-error.js";
export function turnPolicyInput(policy) {
    if (policy === undefined)
        return {};
    if (typeof policy === "string")
        return { turnPolicy: policy };
    return {
        turnPolicy: policy.mode,
        ...(policy.mode === "steer" && policy.principal === "retain" && { retainTurnCaller: true }),
    };
}
// eve keeps the function that creates a session off the public route arguments. teve does the same.
// An agent's files import teve from the built package while tests run teve from source, so the key is global.
const SESSION_CREATOR = Symbol.for("teve.route-session-creator");
export function attachRouteSessionCreator(args, createSession) {
    args[SESSION_CREATOR] = createSession;
    return args;
}
export const readRouteSessionCreator = (args) => args[SESSION_CREATOR];
const route = (method) => (path, handler) => ({
    method,
    path,
    handler,
});
export const GET = route("GET");
export const HEAD = route("HEAD");
export const OPTIONS = route("OPTIONS");
export const POST = route("POST");
const CHANNEL = Symbol.for("teve.channel");
export function defineChannel(definition) {
    return {
        [CHANNEL]: definition,
        routes: definition.routes,
        receive: definition.receive,
        turnPolicy: definition.turnPolicy,
    };
}
export const channelDefinition = (value) => typeof value === "object" && value !== null ? value[CHANNEL] : undefined;
/**
 * A session could not accept a command. eve's client builds one from a 409
 * response and asks `is()` about an error, so this has eve's constructor too.
 */
export class SessionNotActiveError extends EveError {
    static errorName = "SessionNotActiveError";
    retryable;
    constructor(input = {}) {
        const retryable = typeof input === "object" && input.retryable === true;
        super(retryable ? "session_not_ready" : "session_not_active", typeof input === "string"
            ? input
            : retryable
                ? "The session is not ready to accept commands. Retry shortly."
                : "The session is no longer active. Start a new session.");
        this.retryable = retryable;
    }
    /** Also true for an error that crossed an activity or HTTP boundary and kept only its name. */
    static is(error) {
        return EveError.is.call(this, error) || (error instanceof Error && error.name === "SessionNotActiveError");
    }
}
export const isUnanswerableResponseError = (error) => SessionNotActiveError.is(error);
