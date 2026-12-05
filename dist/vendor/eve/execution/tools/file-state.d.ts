import type { AlsContext } from "../../../../sandbox/shims/context.js";
import { ContextKey } from "../../context/key.js";
export interface ReadFileStamp {
    readonly byteLength: number;
    readonly contentHash: string;
    readonly filePath: string;
}
export interface ReadFileState {
    readonly byTarget: Readonly<Record<string, ReadFileStamp>>;
}
export declare const ReadFileStateKey: ContextKey<ReadFileState>;
export declare function normalizeModelPath(path: string): string;
export declare function buildReadFileTargetKey(normalizedPath: string): string;
export declare function createReadFileStamp(input: {
    content: string;
    filePath: string;
}): ReadFileStamp;
export declare function setReadFileStamp(ctx: AlsContext, targetKey: string, stamp: ReadFileStamp): void;
