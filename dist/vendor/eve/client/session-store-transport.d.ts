import { type ClientSession } from "./session.js";
import type { SendTurnPayload, SessionStreamOptions } from "./types.js";
import type { SessionStreamEvent } from "../protocol/session-event.js";
import type { Delivery } from "../shared/delivery.js";
import type { SessionCancelOptions, SessionHandle, SubagentReadable } from "../shared/session.js";
export interface SessionStoreStreamOpenOptions {
    readonly signal: AbortSignal;
    readonly startIndex?: number;
    readonly resolveHeaders: () => Readonly<Record<string, string>> | undefined;
    readonly resolveReconnectPolicy: () => SessionStreamOptions["reconnect"];
    readonly onCaughtUp: () => void;
    readonly onPosition?: (position: number) => void;
}
export interface SessionStoreTransport {
    readonly id: string;
    readonly subagents?: SubagentReadable;
    openStream(options: SessionStoreStreamOpenOptions): AsyncIterable<SessionStreamEvent>;
    sendTurn(input: SendTurnPayload): Promise<Delivery>;
    cancel(options?: SessionCancelOptions): Promise<Delivery>;
    clear(): Promise<Delivery>;
    compact(): Promise<Delivery>;
    end(): Promise<Delivery>;
    dispose?(): Promise<void>;
    prepare?(signal: AbortSignal): Promise<void>;
    readInbox?(): string | undefined;
}
export declare function createHttpSessionTransport(session: ClientSession): SessionStoreTransport;
export declare function createHandleSessionTransport(handle: SessionHandle): SessionStoreTransport;
