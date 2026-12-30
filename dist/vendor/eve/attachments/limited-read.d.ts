import { EveAttachmentError } from "./errors.js";
import type { UploadPolicy } from "../channel/upload-policy.js";
export declare function maxBytesOf(policy: UploadPolicy): number;
export declare function readBoundedBytes(source: Pick<Response, "body" | "headers">, maxBytes: number, createOverLimitError: (maxBytes: number) => Error): Promise<Buffer>;
export declare function readLimitedBytes(response: Pick<Response, "body" | "headers">, maxBytes: number, adapterKind: string): Promise<Buffer>;
export declare function limitedFetch(fetchImpl: typeof globalThis.fetch, maxBytes: number, adapterKind: string): typeof globalThis.fetch;
export declare function assertWithinLimit(bytes: Uint8Array, maxBytes: number, adapterKind: string): void;
export declare function overLimit(maxBytes: number, adapterKind: string): EveAttachmentError;
