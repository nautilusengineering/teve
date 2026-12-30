import type { AppDataMap } from "../protocol/session-projection/public-view.js";
import type { ReplaceSessionOptions, SessionStoreCallbacks, SessionStoreInit, SessionStoreSnapshot } from "./session-store-state.js";
import { type Delivery } from "./delivery.js";
import type { SessionHandle } from "../shared/session.js";
import type { DeliveryReceipt } from "../protocol/delivery.js";
import type { SendTurnPayload, SessionSnapshot } from "./types.js";
export type { CustomDataEvent, ReplaceSessionOptions, SessionStoreCallbacks, SessionStoreInit, SessionStoreSnapshot, SessionStoreStatus, PrepareSend, } from "./session-store-state.js";
declare const detachStore: unique symbol;
declare const attachStore: unique symbol;
declare const bindHandle: unique symbol;
/** An observable durable session. Commands resolve on acceptance; only its stream changes its lifecycle. */
export declare class SessionStore<TData extends AppDataMap = AppDataMap> {
    #private;
    constructor(init: SessionStoreInit);
    get snapshot(): SessionStoreSnapshot<TData>;
    /** Activates observation outside a framework. Release the scope to stop reads, not execution. */
    observe(): () => void;
    setCallbacks(callbacks: SessionStoreCallbacks<TData>): void;
    subscribe(callback: () => void): () => void;
    /**
     * Creates an idle session, sharing creation with sends already in flight, or
     * prepares an existing session's idle owner without a model turn.
     */
    prewarm(): Promise<void>;
    /** Accepts a message or answers. Observe the stream for its durable result. */
    send<TOutput = unknown>(input: SendTurnPayload<TOutput>): Promise<Delivery<TOutput>>;
    /**
     * Follow an accepted delivery in this session until it settles or the session ends.
     * The receipt may come from another store. Repeating it is safe and retries a closed stream.
     * Pass only a receipt returned by `send`, `respond`, `clear`, `compact`, or `end`: a receipt
     * may arrive before its delivery is admitted, so an id the stream never admits keeps the store
     * busy and its stream open until the session ends or `newSession()`.
     * Catch-up updates recorded failures without replaying live completion callbacks.
     * Normal session stream authorization still applies.
     */
    follow(receipt: DeliveryReceipt): void;
    /** Replays through the durable tail; subsequent following obeys `followWhile`. */
    resume(): Promise<void>;
    /** Cancels the current turn, waiting for a pending submission's turn when necessary. */
    cancel(): Promise<Delivery>;
    compact(): Promise<Delivery>;
    clear(): Promise<Delivery>;
    end(): Promise<Delivery>;
    [attachStore](): void;
    [detachStore](): void;
    newSession(): void;
    replaceSession(snapshot: SessionSnapshot, options?: ReplaceSessionOptions): Promise<void>;
    [bindHandle](options: {
        readonly createSession?: () => Promise<SessionHandle>;
        readonly session?: SessionHandle;
    }): void;
}
/** @internal */
export declare function detachSessionStore<TData extends AppDataMap = AppDataMap>(store: SessionStore<TData>): void;
/** @internal */
export declare function attachSessionStore<TData extends AppDataMap = AppDataMap>(store: SessionStore<TData>): void;
export declare function createSessionHandleStore(options: {
    readonly createSession?: () => Promise<SessionHandle>;
    readonly followAgents?: SessionStoreInit["followAgents"];
    readonly optimistic?: boolean;
    readonly prewarm?: boolean;
    readonly session?: SessionHandle;
}): SessionStore;
