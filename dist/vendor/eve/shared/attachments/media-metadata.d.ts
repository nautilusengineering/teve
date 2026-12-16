export interface MediaMetadata {
    readonly mediaType: string;
    readonly size: number;
    readonly width?: number;
    readonly height?: number;
    readonly pages?: number;
}
export declare function estimateMediaTokens(metadata: MediaMetadata): number;
export declare function mediaTypeEssence(value: string): string;
export declare function verifyMediaType(bytes: Uint8Array, declared: string): string;
export declare const INLINE_IMAGE_MEDIA_TYPES: ReadonlySet<string>;
export declare function hasPdfHeader(bytes: Uint8Array): boolean;
export declare function detectImageMediaType(bytes: Uint8Array): string | undefined;
export declare function readImageDimensions(bytes: Uint8Array): {
    readonly width: number;
    readonly height: number;
} | undefined;
