export declare const MAX_OUTPUT_LINES = 2000;
export declare const MAX_OUTPUT_BYTES: number;
export declare const MAX_LINE_LENGTH = 2000;
interface TruncationResult {
    readonly output: string;
    readonly truncated: boolean;
    readonly lineTruncated: boolean;
    readonly totalLines: number;
    readonly outputLines: number;
}
export declare function truncateHead(text: string): TruncationResult;
export declare function truncateTail(text: string): TruncationResult;
export declare function capLineLength(line: string): string;
export {};
