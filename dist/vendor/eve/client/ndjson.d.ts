import { type ReadRecord } from "../protocol/session-events/envelope.js";
export declare function isStreamDisconnectError(error: unknown): boolean;
export declare function cancelUnlockedStream(body: ReadableStream<Uint8Array> | null | undefined): void;
export declare function readNdjsonStream(body: ReadableStream<Uint8Array>, options?: {
    readonly idleTimeoutMs?: number;
    readonly signal?: AbortSignal;
}): AsyncGenerator<ReadRecord>;
