import type { ToolArtifactStore } from "./tool-artifacts.js";
export interface ArtifactBlobObject {
    readonly bytes: Uint8Array;
    readonly etag?: string;
}
export interface ArtifactBlobDriver {
    put(key: string, bytes: Uint8Array, options: {
        contentType: string;
        ifMatch?: string;
        ifNoneMatch?: "*";
        signal?: AbortSignal;
    }): Promise<{
        etag?: string;
    } | void>;
    get(key: string, signal?: AbortSignal): Promise<ArtifactBlobObject | undefined>;
    delete(keys: readonly string[], signal?: AbortSignal): Promise<void>;
    list?(prefix: string, signal?: AbortSignal): Promise<readonly string[]>;
}
export interface BlobToolArtifactStoreOptions {
    prefix?: string;
    maxRetries?: number;
    sweepIntervalMs?: number;
}
export declare class ArtifactBlobPreconditionError extends Error {
    constructor(message?: string);
}
export declare function blobToolArtifactStore(driver: ArtifactBlobDriver, options?: BlobToolArtifactStoreOptions): ToolArtifactStore & {
    sweep(signal?: AbortSignal): Promise<void>;
    close(): void;
};
