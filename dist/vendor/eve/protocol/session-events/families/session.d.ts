import { z } from "zod";
import type { Cause, Envelope, ErrorInfo } from "../envelope.js";
/** The eve instance serving a session, for eval reporters. */
export interface RuntimeIdentity {
    readonly agentId: string;
    readonly agentName?: string;
    readonly eveVersion: string;
    readonly build?: {
        readonly deployedAt?: string;
        readonly gitBranch?: string;
        readonly gitSha?: string;
    };
}
/** W3C trace coordinates, for correlating a session with an observability backend. */
export interface TraceContext {
    readonly traceId: string;
    readonly spanId: string;
    readonly traceFlags: number;
}
/** The retired session replaced by this one; its recorded history stays readable. */
export interface SessionPredecessor {
    readonly sessionId: string;
}
/** The payload of `session.started`: the session begins, with its parent, predecessor, runtime, and trace when known. */
export interface SessionStartedData {
    /** The call whose agent opened this session, for a child session. */
    readonly parent?: {
        readonly sessionId: string;
        readonly callId: string;
    };
    /**
     * The session this one replaced, when eve started it in place of one whose deployment was
     * retired. Its recorded stream stays readable.
     */
    readonly predecessor?: SessionPredecessor;
    readonly runtime?: RuntimeIdentity;
    readonly trace?: TraceContext;
}
/** How a session ended, as recorded on `session.ended`. */
export type SessionOutcome = "completed" | "failed";
/** The payload of `session.ended`: the session ends, with its outcome and, for a failure, what failed. */
export interface SessionEndedData {
    readonly outcome: SessionOutcome;
    /**
     * What failed, for a failed session, such as the `{turnId}` it failed in. The error is
     * {@link SessionEndedData.error}: the turn settles `cancelled` without one of its own, and
     * `failure(view, turnId)` reads this one for it.
     */
    readonly cause?: Cause;
    readonly error?: ErrorInfo;
}
/** The first fact of a session stream. */
export type SessionStarted = Envelope<"session.started", SessionStartedData>;
/** The terminal fact of a session stream. */
export type SessionEnded = Envelope<"session.ended", SessionEndedData>;
/** Any fact in the `session` family. */
export type SessionFact = SessionStarted | SessionEnded;
export declare const traceContext: z.ZodObject<{
    spanId: z.ZodString;
    traceFlags: z.ZodNumber;
    traceId: z.ZodString;
}, z.core.$strip>;
export declare const sessionSchemas: {
    "session.ended": z.ZodObject<{
        data: z.ZodType<unknown, unknown, z.core.$ZodTypeInternals<unknown, unknown>>;
        scope: z.ZodOptional<z.ZodObject<{
            changeId: z.ZodOptional<z.ZodString>;
            runId: z.ZodOptional<z.ZodString>;
            taskId: z.ZodOptional<z.ZodString>;
            turnId: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
        type: z.ZodLiteral<"session.ended">;
    }, z.core.$strip>;
    "session.started": z.ZodObject<{
        data: z.ZodType<unknown, unknown, z.core.$ZodTypeInternals<unknown, unknown>>;
        scope: z.ZodOptional<z.ZodObject<{
            changeId: z.ZodOptional<z.ZodString>;
            runId: z.ZodOptional<z.ZodString>;
            taskId: z.ZodOptional<z.ZodString>;
            turnId: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>;
        type: z.ZodLiteral<"session.started">;
    }, z.core.$strip>;
};
