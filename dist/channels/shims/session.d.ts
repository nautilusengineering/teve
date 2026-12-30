import type { StoredLine } from "../../vendor/eve/protocol/session-events/envelope.js";
import type { SessionAuthContext } from "./channel.js";
export interface OwnedRun {
    readonly status: "running" | "completed" | "failed" | "cancelled";
    readonly attributes: Readonly<Record<string, string | undefined>>;
}
export declare function readOwnedInvocationRun(sessionId: string, auth: SessionAuthContext | null, _request?: Request): Promise<OwnedRun | undefined>;
export declare const invocationContinuationToken: (run: OwnedRun) => string | undefined;
export interface SessionEventStreamOptions {
    readonly follow?: boolean;
    readonly signal?: AbortSignal;
}
export interface PositionedLine {
    readonly position: number;
    readonly line: StoredLine | undefined;
    readonly record: unknown;
}
export declare function readSessionStreamTailIndex(sessionId: string): Promise<number>;
/**
 * A2A readers need a line at the tail before they consider a session current. Emit an empty tail line
 * when the last event has no projection.
 */
export declare function streamSessionLines(sessionId: string, options?: SessionEventStreamOptions): AsyncGenerator<PositionedLine, void, undefined>;
