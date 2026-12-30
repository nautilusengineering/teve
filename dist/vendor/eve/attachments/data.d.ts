export type FileData = {
    readonly kind: "bytes";
    readonly bytes: Buffer;
} | {
    readonly kind: "link";
    readonly url: URL;
} | {
    readonly kind: "reference";
} | {
    readonly kind: "unreadable";
};
export declare function readFileData(data: unknown): FileData;
export declare function isUnresolvedFileData(data: unknown): boolean;
export declare function getKnownByteLength(data: unknown): number | null;
