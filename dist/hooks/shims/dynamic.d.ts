import type { DynamicChannel } from "../../define.js";
import type { SessionAuth, SessionParent, SessionPredecessor } from "../../connections/shims/eve.js";
import type { UserPart } from "../../vendor/eve/protocol/session-events/envelope.js";
import type { SessionView } from "../../vendor/eve/protocol/session-projection/session-view.js";
/** The session's latest turn, running or not. */
export interface DynamicTurn {
    readonly id: string;
    readonly status: "running" | "paused" | "settled";
    readonly input: readonly UserPart[];
}
/** One run of a memo or a hook handler. Pass `idempotencyKey` to external services. */
export interface Occurrence {
    readonly idempotencyKey: string;
    readonly abortSignal: AbortSignal;
}
/** Any plain-JSON value used to key a memo lookup. */
export type DynamicKey = unknown;
/** Runs `fn` the first time the session sees `key` from this definition and keeps the JSON result. */
export type Memo = <T>(key: DynamicKey, fn: (occurrence: Occurrence) => T | Promise<T>) => Promise<T>;
/** The session as of its latest commit: what every hook handler reads. */
export interface SessionFrame {
    readonly session: {
        readonly id: string;
        readonly auth: SessionAuth;
        readonly predecessor?: SessionPredecessor;
        readonly parent?: SessionParent;
    };
    readonly channel: DynamicChannel | null;
    readonly view: SessionView;
    readonly turn: DynamicTurn | null;
    readonly now: Date;
}
