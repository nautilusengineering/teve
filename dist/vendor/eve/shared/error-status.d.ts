export declare function walkErrorChain(error: unknown): Generator<unknown>;
export declare function readHttpStatus(error: unknown): number | undefined;
export declare function readStatusField(value: Record<string, unknown>): number | undefined;
