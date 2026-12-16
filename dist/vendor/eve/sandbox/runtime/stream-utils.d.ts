export interface StreamToBufferOptions {
    readonly maxBytes?: number;
    readonly onOverflow?: () => void;
}
export declare function streamToBuffer(stream: ReadableStream<Uint8Array>, options?: StreamToBufferOptions): Promise<Buffer>;
export declare function bufferToStream(buf: Uint8Array): ReadableStream<Uint8Array>;
