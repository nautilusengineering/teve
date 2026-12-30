import type { SessionStoreTransport } from "./session-store-transport.js";
import type { SessionStreamOptions } from "./types.js";
import type { SessionStreamEvent } from "../protocol/session-event.js";
export interface SessionEventStreamOptions {
    readonly startIndex?: number;
    readonly headers?: Readonly<Record<string, string>>;
    readonly reconnect?: SessionStreamOptions["reconnect"];
    readonly onEvent: (event: SessionStreamEvent, historical: boolean) => void;
    readonly onError: (error: unknown) => void;
    readonly onPosition?: (position: number) => void;
}
export declare class SessionEventStream {
    #private;
    readonly caughtUp: Promise<void>;
    constructor(transport: SessionStoreTransport, options: SessionEventStreamOptions);
    get ended(): boolean;
    setOptions(options: Pick<SessionEventStreamOptions, "headers" | "reconnect">): void;
    close(): void;
}
