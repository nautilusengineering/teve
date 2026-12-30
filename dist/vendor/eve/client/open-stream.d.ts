import type { SessionStreamEvent } from "../protocol/session-event.js";
import type { StoredLine } from "../protocol/session-events/envelope.js";
import type { ClientRedirectPolicy, ReconnectOptions } from "./types.js";
interface ResolvedStreamReconnectPolicy {
    readonly reconnect: boolean;
    readonly retryableStatuses: ReadonlySet<number>;
    readonly baseDelayMs: number;
    readonly maxAttempts: number;
    readonly maxDelayMs: number;
}
export declare const RECONNECT_BACKOFF: {
    readonly baseDelayMs: 250;
    readonly maxDelayMs: 5000;
};
export declare const DEFAULT_STREAM_RECONNECT_POLICY: ResolvedStreamReconnectPolicy;
export declare function isRetryableStreamError(error: unknown, statuses?: ReadonlySet<number>): boolean;
interface FollowStreamInput {
    readonly onOpen?: (headers: Headers) => void;
    readonly onPosition?: (position: number) => void;
    readonly onCaughtUp?: () => void;
    readonly baseUrl: string;
    readonly resolveReconnectPolicy?: () => false | ReconnectOptions | undefined;
    readonly reconnect?: false | ReconnectOptions;
    /** @internal */
    readonly streamReadIdleTimeoutMs?: number;
    readonly resolveHeaders: () => Promise<Headers>;
    readonly redirect?: ClientRedirectPolicy;
    readonly path: string;
    readonly searchParams?: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
    readonly startIndex: number;
    readonly follow?: boolean;
    readonly opened?: PendingStream;
}
interface OpenStreamInput extends FollowStreamInput {
    readonly requestTailIndex?: boolean;
}
export interface FollowedLine {
    readonly line: StoredLine | undefined;
    readonly position: number;
}
export declare function followStreamLines(input: FollowStreamInput): AsyncGenerator<FollowedLine>;
/** One v26 event read from a line, with the position to resume from once it's handled. */
export interface FollowedEvent {
    readonly event: SessionStreamEvent;
    /**
     * The cursor after this event: past its line once the line's last event is handled, at the
     * line before then, so a resume re-reads the rest of the line.
     */
    readonly cursor: number;
}
export declare function followStreamIterable(input: FollowStreamInput): AsyncGenerator<FollowedEvent>;
export interface PendingStream {
    readonly opened: Promise<OpenedStream | undefined>;
    cancel(): void;
}
export interface OpenedStream {
    readonly response: Response;
    close(): void;
    readonly tailIndex: number | undefined;
}
export declare function openedStreamFromResponse(response: Response, onClose?: () => void): OpenedStream;
export declare function openStreamBody(input: OpenStreamInput & {
    readonly retryPolicy?: ResolvedStreamReconnectPolicy;
}): Promise<OpenedStream>;
export declare function sleep(ms: number, signal?: AbortSignal): Promise<void>;
export {};
