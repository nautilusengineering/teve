import type { SessionStreamEvent } from "../protocol/session-event.js";
import { type ClientSession } from "./session.js";
import type { SessionStreamOptions } from "./types.js";
export interface SessionEventStreamOptions {
    readonly startIndex?: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly reconnect?: SessionStreamOptions["reconnect"];
    readonly onEvent: (event: SessionStreamEvent, historical: boolean) => void;
    readonly onError: (error: unknown) => void;
}
export declare class SessionEventStream {
    #private;
    readonly caughtUp: Promise<void>;
    constructor(session: ClientSession, options: SessionEventStreamOptions);
    get ended(): boolean;
    setOptions(options: Pick<SessionEventStreamOptions, "headers" | "reconnect">): void;
    close(): void;
}
