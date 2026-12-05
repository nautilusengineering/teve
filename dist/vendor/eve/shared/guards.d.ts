export declare function isObject(value: unknown): value is Record<string, unknown>;
export declare function isNonEmptyString(value: unknown): value is string;
export declare function readNonEmptyString(value: unknown): string | undefined;
export declare function isThenable(value: unknown): value is PromiseLike<unknown>;
export declare function isErrnoCode(error: unknown, code: string): boolean;
export declare function isPlainRecord(value: unknown): value is Record<string, unknown>;
