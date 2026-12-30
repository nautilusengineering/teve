import { type MediaMetadata } from "./media-metadata.js";
export declare const SANDBOX_URL_SCHEME = "eve-sandbox:";
export declare const INLINE_PDF_MAX_BYTES: number;
export interface SandboxRef extends MediaMetadata {
    readonly path: string;
}
export declare function encodeSandboxRef(ref: SandboxRef): URL;
export declare function decodeSandboxRef(value: URL | string): SandboxRef;
export declare function inlinesSandboxRefAsBytes(ref: SandboxRef): boolean;
export declare function isSandboxRefUrl(value: unknown): value is URL;
