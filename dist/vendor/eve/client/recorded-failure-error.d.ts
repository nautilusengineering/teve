import type { ErrorInfo } from "../protocol/session-events/envelope.js";
import type { SessionView } from "../protocol/session-projection/tables.js";
import { EveError } from "../shared/eve-error.js";
/**
 * A turn that failed on the server, read from the session's events. `message` is the recorded
 * failure's message, and `name` is its recorded code, such as `MODEL_CALL_FAILED`. `info` is the
 * full recorded `ErrorInfo`: its `code`, and its `name`, `id` (the support ID), and `hint` when
 * present. Narrow with `TurnFailedError.is(error)`.
 */
export declare class TurnFailedError extends EveError {
    static readonly errorName = "TurnFailedError";
    readonly code: "turn_failed";
    /** The failed turn's ID. */
    readonly turnId: string;
    /** The failure the server recorded. */
    readonly info: ErrorInfo;
    constructor(turnId: string, info: ErrorInfo);
}
/**
 * A session that failed on the server, read from the session's events. `message` is the
 * recorded failure's message, and `name` is its recorded code, such as `SESSION_FAILED`. `info` is
 * the full recorded `ErrorInfo`: its `code`, and its `name`, `id` (the support ID), and `hint` when
 * present. Narrow with `SessionFailedError.is(error)`.
 */
export declare class SessionFailedError extends EveError {
    static readonly errorName = "SessionFailedError";
    readonly code: "session_failed";
    /** The failure the server recorded. */
    readonly info: ErrorInfo;
    constructor(info: ErrorInfo);
}
export declare function recordedFailure(view: SessionView, turnId: string | undefined): TurnFailedError | SessionFailedError | undefined;
