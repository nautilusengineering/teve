export declare class CompactionOverLimitError extends Error {
    readonly name: string;
}
export declare class CompactionResultOverLimitError extends CompactionOverLimitError {
    readonly name = "CompactionResultOverLimitError";
}
